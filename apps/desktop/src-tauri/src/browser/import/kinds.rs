//! Importing each kind of data: cookies, saved passwords, and history.
//!
//! Each importer reads from a mark (or everything), stores what it read, and
//! says how far it is now stored; `import_into` moves the mark only then.

use tauri::AppHandle;
use zeroize::Zeroizing;

#[cfg(target_os = "macos")]
use super::cookie_store;
use super::{chrome, chrome_data, cookie_spec, crypto};
use crate::browser::history::queries;
use crate::browser::history::recorder::{clean_visit, now_ms};
use crate::browser::passwords::{origin::password_origin, vault};
use crate::browser::profile::store::BrowserStore;

/// What one kind brought in, and how far it is now stored.
pub(super) struct Landed {
    pub count: u32,
    /// Where the next read of this kind may start; `None` leaves it as is.
    pub mark: Option<i64>,
}

pub(super) fn import_cookies(
    app: &AppHandle,
    data_store: [u8; 16],
    profile_dir: &std::path::Path,
    key: &[u8; 16],
    after: Option<i64>,
) -> Result<Landed, String> {
    let chrome = chrome::read_cookies(profile_dir, after)?;
    let now = now_ms() as f64 / 1000.0;
    let specs: Vec<cookie_spec::CookieSpec> = chrome
        .rows
        .iter()
        .filter_map(|row| {
            let hashed_host = chrome.hashed_values.then_some(row.host.as_str());
            let value = crypto::decrypt_value(&row.encrypted_value, key, hashed_host).ok()?;
            cookie_spec::from_chrome(row, value, now)
        })
        .collect();
    // Written and read back as a whole, so the mark is safe to move.
    let count = write_cookies(app, data_store, specs)?;
    Ok(Landed {
        count,
        mark: chrome.newest,
    })
}

#[cfg(target_os = "macos")]
fn write_cookies(
    app: &AppHandle,
    data_store: [u8; 16],
    specs: Vec<cookie_spec::CookieSpec>,
) -> Result<u32, String> {
    cookie_store::write(app, data_store, specs)
}

#[cfg(not(target_os = "macos"))]
fn write_cookies(
    _app: &AppHandle,
    _data_store: [u8; 16],
    _specs: Vec<cookie_spec::CookieSpec>,
) -> Result<u32, String> {
    Err("Importing sign-ins needs macOS.".to_owned())
}

pub(super) fn import_passwords(
    store: &BrowserStore,
    profile_dir: &std::path::Path,
    key: &[u8; 16],
    after: Option<i64>,
) -> Result<Landed, String> {
    let logins = chrome_data::read_logins(profile_dir, after)?;
    let mut imported = 0u32;
    let mut unsaved = false;
    for login in logins.rows {
        let Some(origin) = password_origin(&login.origin_url) else {
            continue;
        };
        let Ok(password) =
            crypto::decrypt_password(&login.encrypted_password, key).map(Zeroizing::new)
        else {
            continue;
        };
        // One unreadable or unwritable login never stops the rest. One that
        // could not be saved keeps the mark back, so the next sync retries
        // it; one that cannot be decrypted never will be, so it does not.
        match vault::import(store, &origin, login.username.trim(), &password) {
            Ok(true) => imported += 1,
            Ok(false) => {}
            Err(_) => unsaved = true,
        }
    }
    Ok(Landed {
        count: imported,
        mark: logins.newest.filter(|_| !unsaved),
    })
}

pub(super) fn import_history(
    store: &BrowserStore,
    profile_dir: &std::path::Path,
    after: Option<i64>,
) -> Result<Landed, String> {
    let now = now_ms();
    let history = chrome_data::read_history(profile_dir, now, after)?;
    let entries: Vec<queries::HistoryEntry> = history
        .rows
        .into_iter()
        .filter_map(|entry| {
            let visit = clean_visit(&entry.url, &entry.title, entry.last_visit_ms)?;
            Some(queries::HistoryEntry {
                url: visit.url,
                title: visit.title,
                ..entry
            })
        })
        .collect();
    // One transaction: every row is stored, or none and the mark stays.
    let merged = store.with(|c| queries::merge_entries(c, &entries))?;
    let _ = store.with(|c| queries::prune(c, now));
    Ok(Landed {
        count: u32::try_from(merged).unwrap_or(u32::MAX),
        mark: history.newest,
    })
}
