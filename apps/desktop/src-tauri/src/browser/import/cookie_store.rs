//! Write imported cookies into the built-in browser's own WebKit store.
//!
//! Cookies are built as `NSHTTPCookie`s with every attribute Chrome kept
//! (domain exactly, expiry, `HttpOnly`, `SameSite`) and set on the store the
//! profile's tabs use, in small batches on the main thread. The main thread never waits:
//! WebKit calls back when each batch is stored, and this worker thread waits
//! for that with a timeout. The count reported is what WebKit's store holds
//! afterwards, read back, never what was merely sent.
//!
//! ```text
//!   worker ── batch ──▶ main thread: setCookie x N ──▶ WebKit ── done ──┐
//!     ▲                                                                  │
//!     └──────────────── wait (bounded) ◀─────────────────────────────────┘
//!   worker ── read back ──▶ main thread: getAllCookies ──▶ count matches
//! ```

use std::collections::HashSet;
use std::ptr::NonNull;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::mpsc::SyncSender;
use std::sync::Arc;
use std::time::Duration;

use block2::RcBlock;
use objc2::rc::Retained;
use objc2::runtime::AnyObject;
use objc2::MainThreadMarker;
use objc2_foundation::{
    ns_string, NSArray, NSDate, NSHTTPCookie, NSHTTPCookieDomain, NSHTTPCookieExpires,
    NSHTTPCookieName, NSHTTPCookiePath, NSHTTPCookiePropertyKey, NSHTTPCookieSameSiteLax,
    NSHTTPCookieSameSitePolicy, NSHTTPCookieSameSiteStrict, NSHTTPCookieSecure, NSHTTPCookieValue,
    NSHTTPCookieVersion, NSMutableDictionary, NSString,
};
use objc2_web_kit::WKHTTPCookieStore;
use tauri::AppHandle;

use super::cookie_spec::{CookieSpec, SameSite};
use crate::browser::main_thread::on_main_and_wait;
use crate::browser::passwords::page::browser_data_store;

/// Small enough that one batch never holds the main thread noticeably.
const BATCH: usize = 200;
/// WebKit stores a batch in milliseconds; this only bounds a stuck store.
const BATCH_TIMEOUT: Duration = Duration::from_secs(10);
const TOO_LONG: &str = "Importing sign-ins took too long. Try again.";

type CookieKey = (String, String, String);

/// Store every cookie in WebKit data store `data_store`, then return how many
/// it really holds.
pub fn write(app: &AppHandle, data_store: [u8; 16], specs: Vec<CookieSpec>) -> Result<u32, String> {
    let wanted: HashSet<CookieKey> = specs.iter().map(key_of).collect();
    let mut specs = specs;
    while !specs.is_empty() {
        let batch: Vec<CookieSpec> = specs.drain(..specs.len().min(BATCH)).collect();
        on_main_and_wait(app, BATCH_TIMEOUT, TOO_LONG, move |done| {
            set_batch(data_store, &batch, done)
        })?;
    }
    let stored = on_main_and_wait(app, BATCH_TIMEOUT, TOO_LONG, move |done| {
        read_keys(data_store, done)
    })?;
    Ok(u32::try_from(wanted.intersection(&stored).count()).unwrap_or(u32::MAX))
}

fn cookie_store(data_store: [u8; 16]) -> Option<Retained<WKHTTPCookieStore>> {
    let mtm = MainThreadMarker::new()?;
    Some(unsafe { browser_data_store(mtm, data_store).httpCookieStore() })
}

fn set_batch(data_store: [u8; 16], batch: &[CookieSpec], done: SyncSender<()>) {
    let Some(store) = cookie_store(data_store) else {
        return;
    };
    let cookies: Vec<Retained<NSHTTPCookie>> = batch.iter().filter_map(ns_cookie).collect();
    if cookies.is_empty() {
        let _ = done.try_send(());
        return;
    }
    let remaining = Arc::new(AtomicUsize::new(cookies.len()));
    for cookie in &cookies {
        let remaining = remaining.clone();
        let done = done.clone();
        let stored = RcBlock::new(move || {
            if remaining.fetch_sub(1, Ordering::AcqRel) == 1 {
                let _ = done.try_send(());
            }
        });
        unsafe { store.setCookie_completionHandler(cookie, Some(&stored)) };
    }
}

fn read_keys(data_store: [u8; 16], done: SyncSender<HashSet<CookieKey>>) {
    let Some(store) = cookie_store(data_store) else {
        return;
    };
    let block = RcBlock::new(move |cookies: NonNull<NSArray<NSHTTPCookie>>| {
        let cookies = unsafe { cookies.as_ref() };
        let keys = cookies
            .iter()
            .map(|cookie| {
                (
                    cookie.domain().to_string(),
                    cookie.name().to_string(),
                    cookie.path().to_string(),
                )
            })
            .collect();
        let _ = done.try_send(keys);
    });
    unsafe { store.getAllCookies(&block) };
}

fn key_of(spec: &CookieSpec) -> CookieKey {
    (spec.domain.clone(), spec.name.clone(), spec.path.clone())
}

/// Build one cookie; `None` if Foundation rejects the properties.
fn ns_cookie(spec: &CookieSpec) -> Option<Retained<NSHTTPCookie>> {
    let truthy = ns_string!("TRUE");
    let name = NSString::from_str(&spec.name);
    let value = NSString::from_str(&spec.value);
    let domain = NSString::from_str(&spec.domain);
    let path = NSString::from_str(&spec.path);
    unsafe {
        let properties: Retained<NSMutableDictionary<NSHTTPCookiePropertyKey, AnyObject>> =
            NSMutableDictionary::from_slices(
                &[
                    NSHTTPCookieName,
                    NSHTTPCookieValue,
                    NSHTTPCookieDomain,
                    NSHTTPCookiePath,
                    NSHTTPCookieVersion,
                ],
                &[&name, &value, &domain, &path, ns_string!("0")],
            );
        // Foundation treats the mere presence of these keys as "on", so they
        // are only ever added when on.
        if spec.secure {
            properties.insert(NSHTTPCookieSecure, truthy);
        }
        if spec.http_only {
            properties.insert(ns_string!("HttpOnly"), truthy);
        }
        match spec.same_site {
            SameSite::Lax => properties.insert(NSHTTPCookieSameSitePolicy, NSHTTPCookieSameSiteLax),
            SameSite::Strict => {
                properties.insert(NSHTTPCookieSameSitePolicy, NSHTTPCookieSameSiteStrict)
            }
            SameSite::Unrestricted => {}
        }
        if let Some(expires) = spec.expires_unix {
            let date = NSDate::dateWithTimeIntervalSince1970(expires);
            properties.insert(NSHTTPCookieExpires, &*date);
        }
        NSHTTPCookie::cookieWithProperties(&properties)
    }
}
