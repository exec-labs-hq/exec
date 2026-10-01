//! Importing from the person's real browser.
//!
//! The payoff of the built-in browser is that it starts already signed in and
//! already familiar. A chosen Chrome profile's cookies, saved passwords, and
//! history are copied in without asking the person to quit Chrome.
//!
//! ```text
//!   Settings > Browser ── browser_import_sources ─▶ list Chrome profiles
//!                      ── browser_import(request) ─┐  (worker thread)
//!                                                  ▼
//!        Chrome's Keychain key ─▶ which Exec profile (see `into`)
//!        copy profile databases (read-only) ─▶ decrypt ─▶ into that profile:
//!             history ─▶ its history (merged)
//!             passwords ─▶ Keychain + its saved-password list (Exec's own win)
//!             cookies ─▶ its WebKit store (every attribute kept)
//!        who it is (name, email, picture) ─▶ the profile ─▶ it is used
//! ```
//!
//! Sync (`browser_profile_sync`) runs the same import again for a profile
//! from the Chrome profile it is linked to, and keeps the profile in use.

mod chrome;
mod chrome_data;
mod cookie_spec;
#[cfg(target_os = "macos")]
mod cookie_store;
mod crypto;
mod db_copy;
mod identity;
mod into;
mod kinds;

// Glob, so the hidden items `#[tauri::command]` generates travel with it.
pub use into::*;

use serde::{Deserialize, Serialize};
use tauri::AppHandle;

use kinds::{import_cookies, import_history, import_passwords, Landed};

use super::profile::commands::profiles_of;
use super::profile::sync_marks::{self, SyncKind};
use super::profile::{blocking, switch_to, BrowserProfile};

/// One importable profile within a browser, shaped for the picker.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportProfile {
    pub id: String,
    pub name: String,
    pub email: Option<String>,
    /// A `data:` URL of the account picture, when Chrome has one.
    pub picture: Option<String>,
    pub path: String,
    pub cookie_count: u32,
}

/// One browser Exec can import from, available or not with a plain reason.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportBrowser {
    pub id: String,
    pub name: String,
    pub available: bool,
    pub reason: Option<String>,
    pub profiles: Vec<ImportProfile>,
}

/// What the person chose to import, from the dialog.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportRequest {
    pub profile_path: String,
    pub cookies: bool,
    #[serde(default)]
    pub passwords: bool,
    #[serde(default)]
    pub history: bool,
}

/// What actually landed, so the dialog can confirm honestly.
#[derive(Debug, Default, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportResult {
    pub cookies_imported: u32,
    pub passwords_imported: u32,
    pub history_imported: u32,
}

/// List the browsers and profiles Exec can import from.
#[tauri::command]
pub fn browser_import_sources() -> Result<Vec<ImportBrowser>, String> {
    if crate::qa::enabled() {
        return Ok(Vec::new());
    }
    Ok(vec![chrome::describe_source(), safari_placeholder()])
}

/// Safari is shown so the person sees it is understood, but its cookies live in
/// a different, binary format that Phase 1 does not read yet.
fn safari_placeholder() -> ImportBrowser {
    ImportBrowser {
        id: "safari".to_owned(),
        name: "Safari".to_owned(),
        available: false,
        reason: Some("Safari import is coming soon.".to_owned()),
        profiles: Vec::new(),
    }
}

/// Import the chosen data into the profile for that Chrome profile, then use
/// it. Runs on a worker thread: it reads files, asks the Keychain for
/// Chrome's key, and writes one Keychain item per password.
#[tauri::command]
pub async fn browser_import(
    app: AppHandle,
    request: ImportRequest,
) -> Result<ImportResult, String> {
    if crate::qa::enabled() {
        return Err("Browser import is unavailable in isolated QA.".into());
    }
    blocking(move || import_blocking(&app, &request)).await
}

fn import_blocking(app: &AppHandle, request: &ImportRequest) -> Result<ImportResult, String> {
    if !(request.cookies || request.passwords || request.history) {
        return Ok(ImportResult::default());
    }
    let profile_dir = chrome::resolve_profile_dir(&request.profile_path)?;
    // Before anything changes: a Keychain prompt the person declines leaves
    // no new profile behind, and a prompt waiting on them holds no lock.
    let key = chrome_key(request)?;
    let profiles = profiles_of(app)?;
    let changes = profiles.begin_changes();
    let id = into::target(app, &profiles, &changes, &profile_dir)?;
    let result = import_into(
        app,
        &profiles,
        &id,
        &profile_dir,
        request,
        key.as_ref(),
        Scope::Everything,
    )?;
    into::record_sync(app, &profiles, &changes, &id, &profile_dir)?;
    switch_to(app, &profiles, &changes, &id)?;
    Ok(result)
}

/// How much of a Chrome profile an import reads.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Scope {
    /// All of it: an import the person asked for from the dialog.
    Everything,
    /// What changed since the last read of each kind: a sync.
    Changes,
}

/// Chrome's decryption key, when cookies or passwords are wanted.
fn chrome_key(request: &ImportRequest) -> Result<Option<[u8; 16]>, String> {
    if !(request.cookies || request.passwords) {
        return Ok(None);
    }
    Ok(Some(crypto::derive_key(&chrome::safe_storage_password()?)))
}

/// Copy the chosen kinds from a Chrome profile into Exec profile `id`.
/// `key` is present whenever cookies or passwords are chosen.
///
/// Each kind reads from its sync mark (or everything), and its mark moves
/// forward only once its rows are stored, so an import that fails part way
/// reads the unstored part again next time.
fn import_into(
    app: &AppHandle,
    profiles: &BrowserProfile,
    id: &str,
    profile_dir: &std::path::Path,
    request: &ImportRequest,
    key: Option<&[u8; 16]>,
    scope: Scope,
) -> Result<ImportResult, String> {
    let target = into::open(profiles, id)?;
    let folder = into::folder_of(profile_dir)?;
    let registry = profiles.registry()?;
    let read_after = |kind: SyncKind| -> Result<Option<i64>, String> {
        match scope {
            Scope::Everything => Ok(None),
            Scope::Changes => registry.with(|c| sync_marks::read_after(c, id, folder, kind)),
        }
    };
    let stored = |kind: SyncKind, landed: Landed| -> Result<u32, String> {
        if let Some(mark) = landed.mark {
            registry.with(|c| sync_marks::advance(c, id, folder, kind, mark))?;
        }
        Ok(landed.count)
    };

    let mut result = ImportResult::default();
    if request.history {
        let after = read_after(SyncKind::History)?;
        let landed = import_history(&*target.store()?, profile_dir, after)?;
        result.history_imported = stored(SyncKind::History, landed)?;
    }
    if let Some(key) = key {
        if request.passwords {
            let after = read_after(SyncKind::Passwords)?;
            let landed = import_passwords(&*target.store()?, profile_dir, key, after)?;
            result.passwords_imported = stored(SyncKind::Passwords, landed)?;
        }
        if request.cookies {
            let after = read_after(SyncKind::Cookies)?;
            let landed = import_cookies(app, target.data_store, profile_dir, key, after)?;
            result.cookies_imported = stored(SyncKind::Cookies, landed)?;
        }
    }
    Ok(result)
}

/// The Chrome profile folder signed in with `email`, when exactly one is.
pub(crate) fn chrome_folder_for_email(email: &str) -> Option<String> {
    let root = chrome::chrome_root()?;
    identity::folder_for_email(&identity::read_profile_identities(&root), email)
}
