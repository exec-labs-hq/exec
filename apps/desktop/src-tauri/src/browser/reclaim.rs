//! Internal cleanup of pages whose account is no longer current.
//!
//! This path deliberately bypasses the command gate (`access.rs`): an old account's page must always
//! be hideable and closable, whoever asks. It hides the page at once, then closes it through the
//! existing bounded close recovery. It touches only that page's own label, so it can never release
//! a newer claim on another page, and a failed close stays tracked for retry.

use tauri::{AppHandle, Manager};

use super::closing::close_page_or_schedule;
use super::retry::CloseRetryOwner;
use super::BrowserState;

/// Hide and close `label`'s page now. Main thread only: it touches WebKit.
fn reclaim_on_main(app: &AppHandle, label: &str) {
    let state = app.state::<BrowserState>();
    state.set_visible(label, false);
    state.set_frozen(label, false);
    if let Some(webview) = app.get_webview(label) {
        let _ = webview.hide();
    }
    let _ = close_page_or_schedule(app, &state, label, CloseRetryOwner::PageRelease);
}

/// Queue reclamation of one page. Never blocks the caller, and is safe from any thread.
pub(crate) fn reclaim_account_page(app: &AppHandle, label: &str) {
    let (work_app, work_label) = (app.clone(), label.to_owned());
    if app
        .run_on_main_thread(move || reclaim_on_main(&work_app, &work_label))
        .is_err()
    {
        // The event loop is gone; fall back to the bounded retry owner so the page is not stranded.
        let state = app.state::<BrowserState>();
        super::retry::schedule_release_retry(app, &state, label, CloseRetryOwner::PageRelease);
    }
}

/// Reclaim every page captured for an account that is no longer current. Called at browser command
/// boundaries and on any refused label; a root account-change hook may call it too.
pub(crate) fn reclaim_stale_account_pages(app: &AppHandle) {
    for label in app.state::<BrowserState>().stale_account_labels() {
        reclaim_account_page(app, &label);
    }
}
