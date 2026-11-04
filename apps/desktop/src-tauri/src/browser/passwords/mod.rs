//! Saved passwords for the built-in browser.
//!
//! Secrets live in the macOS Keychain; the browser store keeps only which
//! sites and usernames have one. The UI never receives a password: it lists
//! logins, answers "Save password?", and asks Rust to fill a login, which Rust
//! does straight into the page's isolated helper world.
//!
//! ```text
//!   page (helper script) ──sign-in──▶ capture ──offer──▶ toolbar key button
//!   toolbar ──answer / fill(id)──▶ commands here ──▶ vault (Keychain + store)
//!                                              └──fill──▶ page (helper script)
//! ```

pub(crate) mod capture;
pub(crate) mod offers;
pub(crate) mod origin;
#[cfg(target_os = "macos")]
pub(crate) mod page;
pub(crate) mod vault;

use serde::Serialize;
use tauri::{AppHandle, State};
use zeroize::Zeroizing;

use super::profile::{blocking, BrowserProfile};
use super::BrowserState;
pub use vault::SavedLogin;

/// Every saved login, for Settings.
#[tauri::command]
pub async fn browser_passwords_list(
    profile: State<'_, BrowserProfile>,
) -> Result<Vec<SavedLogin>, String> {
    let store = profile.store()?;
    blocking(move || vault::list(&store)).await
}

/// Saved logins for the site a tab is on now, for the toolbar key button.
#[tauri::command]
pub async fn browser_passwords_for_tab(
    profile: State<'_, BrowserProfile>,
    browser: State<'_, BrowserState>,
    label: String,
) -> Result<Vec<SavedLogin>, String> {
    let Some(origin) = tab_origin(&browser, &label) else {
        return Ok(Vec::new());
    };
    let store = profile.store()?;
    blocking(move || vault::for_origin(&store, &origin)).await
}

/// Fill one saved login into the tab, only if the tab is still on its site.
#[tauri::command]
pub async fn browser_password_fill(
    app: AppHandle,
    profile: State<'_, BrowserProfile>,
    browser: State<'_, BrowserState>,
    label: String,
    id: String,
) -> Result<(), String> {
    let store = profile.store()?;
    let origin = tab_origin(&browser, &label).ok_or(WRONG_SITE)?;
    let password = blocking(move || {
        let login = vault::get(&store, &id)?.ok_or("That saved password was removed.")?;
        if login.origin != origin {
            return Err(WRONG_SITE.to_owned());
        }
        let password = vault::reveal_for_fill(&store, &id)?;
        Ok((login, password))
    })
    .await?;
    let (login, password) = password;
    #[derive(Serialize)]
    struct FillLogin<'a> {
        origin: &'a str,
        username: &'a str,
        password: &'a str,
    }
    let json = serde_json::to_string(&FillLogin {
        origin: &login.origin,
        username: &login.username,
        password: &password,
    })
    .map(Zeroizing::new)
    .map_err(|error| error.to_string())?;
    fill_page(&app, &label, json)
}

/// Answer the toolbar's "Save password?" prompt.
#[tauri::command]
pub async fn browser_password_answer(
    profile: State<'_, BrowserProfile>,
    label: String,
    offer_id: String,
    save: bool,
) -> Result<(), String> {
    // The offer and its save belong to one profile: a prompt from a profile
    // switched away from is gone with it, so it can never save into another.
    let active = profile.active();
    let Some(offer) = active.passwords().take_offer(&label, &offer_id) else {
        return Ok(());
    };
    if !save {
        return Ok(());
    }
    let store = active.store()?;
    blocking(move || vault::save(&store, &offer.origin, &offer.username, &offer.password)).await
}

/// Delete one saved login.
#[tauri::command]
pub async fn browser_password_delete(
    profile: State<'_, BrowserProfile>,
    id: String,
) -> Result<(), String> {
    let store = profile.store()?;
    blocking(move || vault::delete(&store, &id)).await
}

const WRONG_SITE: &str = "This tab is no longer on the site for that password.";

/// The password origin of the page a tab shows now, from the shell's own
/// navigation record (never from the UI).
fn tab_origin(browser: &BrowserState, label: &str) -> Option<String> {
    browser.check_access(label).ok()?;
    let tabs = browser.tabs.lock().ok()?;
    origin::password_origin(tabs.get(label)?.current()?)
}

#[cfg(target_os = "macos")]
fn fill_page(app: &AppHandle, label: &str, json: Zeroizing<String>) -> Result<(), String> {
    page::fill(&super::webview::tab_webview(app, label)?, json)
}

#[cfg(not(target_os = "macos"))]
fn fill_page(_app: &AppHandle, _label: &str, _json: Zeroizing<String>) -> Result<(), String> {
    Err("Saved passwords are not available on this system yet.".to_owned())
}

/// Offer to save a sign-in staged on this tab, now that its page moved on.
pub(crate) fn on_page_load_started(app: &AppHandle, label: &str, profile_id: &str) {
    capture::commit(app, label, profile_id);
}
