//! Browsing history for the built-in browser.
//!
//! A visit is recorded when a tab's main page finishes loading, from the same
//! WebKit callback that drives the address bar, so iframes and failed loads
//! never enter history. Reads (the history page and address-bar suggestions)
//! run on worker threads.

pub(crate) mod icons;
pub(crate) mod queries;
pub(crate) mod recorder;

use tauri::{AppHandle, Manager, State};

use super::profile::{blocking, BrowserProfile};
// Glob, so the hidden items `#[tauri::command]` generates travel with it.
pub use icons::*;
pub use queries::HistoryEntry;

/// Record a finished main-page load for `webview`, a page of profile
/// `profile_id`, into that profile only while it is in use. Called on the main
/// thread; the title is read there (a cheap property read) and the save is
/// queued.
pub(crate) fn record_page_load(
    app: &AppHandle,
    webview: &tauri::Webview,
    profile_id: &str,
    url: String,
) {
    let app = app.clone();
    let profile_id = profile_id.to_owned();
    let _ = webview.with_webview(move |platform| {
        let title = page_title(&platform);
        let Some(profile) = app
            .try_state::<BrowserProfile>()
            .and_then(|profiles| profiles.active_if(&profile_id))
        else {
            return;
        };
        if let Some(recorder) = profile.recorder() {
            recorder.record(&url, &title);
        }
    });
}

#[cfg(target_os = "macos")]
fn page_title(platform: &tauri::webview::PlatformWebview) -> String {
    let view = platform.inner() as *const objc2_web_kit::WKWebView;
    // SAFETY: wry hands us its live WKWebView on the main thread, where this
    // closure runs; the reference does not outlive the closure.
    unsafe { view.as_ref() }
        .and_then(|view| unsafe { view.title() })
        .map(|title| title.to_string())
        .unwrap_or_default()
}

#[cfg(not(target_os = "macos"))]
fn page_title(_platform: &tauri::webview::PlatformWebview) -> String {
    String::new()
}

/// History, newest first, optionally searched, one page at a time.
#[tauri::command]
pub async fn browser_history_list(
    profile: State<'_, BrowserProfile>,
    query: Option<String>,
    before_ms: Option<i64>,
    limit: Option<i64>,
) -> Result<Vec<HistoryEntry>, String> {
    let store = profile.store()?;
    let query = query.unwrap_or_default();
    let limit = limit.unwrap_or(queries::MAX_PAGE);
    blocking(move || store.with(|c| queries::list(c, &query, before_ms, limit))).await
}

/// Address-bar suggestions for the typed text.
#[tauri::command]
pub async fn browser_history_suggest(
    profile: State<'_, BrowserProfile>,
    text: String,
) -> Result<Vec<HistoryEntry>, String> {
    let store = profile.store()?;
    blocking(move || store.with(|c| queries::suggest(c, &text))).await
}

/// Remove one address from history.
#[tauri::command]
pub async fn browser_history_delete(
    profile: State<'_, BrowserProfile>,
    url: String,
) -> Result<(), String> {
    let store = profile.store()?;
    blocking(move || store.with(|c| queries::delete_url(c, &url))).await
}

/// Remove all history.
#[tauri::command]
pub async fn browser_history_clear(profile: State<'_, BrowserProfile>) -> Result<(), String> {
    let store = profile.store()?;
    blocking(move || store.with(|c| queries::clear(c))).await
}
