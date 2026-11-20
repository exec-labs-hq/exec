//! Closing browser tabs and their pages.
//!
//! ```text
//!   browser_close ─────▶ close_tab: page + its popout window
//!   reload after a profile switch ─▶ close_page: the page only, reopened in place
//!   Console reload ────▶ release_all_tabs: every tab, as no UI is left to own them
//! ```

use std::collections::HashMap;
use std::sync::Mutex;

use tauri::{AppHandle, Manager, State, Window};

use super::popout::popout_window_label;
use super::profile::BrowserProfile;
use super::reload::close_page_for_reload;
use super::retry::{clear_release_retry, schedule_release_retry, CloseRetryOwner};
use super::webview::hosts;
use super::BrowserState;

/// Destroy the webview and forget its navigation state. Idempotent: closing a
/// tab whose webview is already gone is a no-op, never an error.
#[tauri::command]
pub fn browser_close(
    app: AppHandle,
    state: State<'_, BrowserState>,
    label: String,
) -> Result<(), String> {
    // An earlier account's page is reclaimed through the internal path, never driven from here.
    if !state.account_live(&label) {
        super::reclaim::reclaim_account_page(&app, &label);
        return Ok(());
    }
    close_tab(&app, &state, &label)
}

/// Release a pane's native page when its React owner unmounts.
///
/// A page may have moved to a popout between the UI scheduling this call and
/// native execution. In that case the old window must leave it alone: the
/// popout still owns the page and will reattach it when it closes.
#[tauri::command]
pub fn browser_release(
    app: AppHandle,
    window: Window,
    state: State<'_, BrowserState>,
    label: String,
) -> Result<(), String> {
    if !state.account_live(&label) {
        super::reclaim::reclaim_account_page(&app, &label);
        return Ok(());
    }
    let known = state
        .tabs
        .lock()
        .map_err(|_| "Browser state is unavailable.")?
        .contains_key(&label);
    if !known {
        state.cancel_pending_person_page(&label);
        return Ok(());
    }
    if let Some(webview) = app.get_webview(&label) {
        if !hosts(&window, &webview) {
            return Ok(());
        }
    }
    close_page_or_schedule(&app, &state, &label, CloseRetryOwner::PageRelease).map(|_| ())
}

pub(crate) fn close_tab(app: &AppHandle, state: &BrowserState, label: &str) -> Result<(), String> {
    close_tab_with_owner(app, state, label, CloseRetryOwner::TabClose)
}

pub(super) fn close_tab_with_owner(
    app: &AppHandle,
    state: &BrowserState,
    label: &str,
    owner: CloseRetryOwner,
) -> Result<(), String> {
    if !recover_close(
        || close_tab_now(app, state, label),
        || schedule_release_retry(app, state, label, owner),
    )? {
        return Ok(());
    }
    Ok(())
}

fn close_tab_now(app: &AppHandle, state: &BrowserState, label: &str) -> Result<bool, String> {
    if !close_page(app, state, label)? {
        close_popout(app, label)?;
        return Ok(false);
    }
    close_popout(app, label)?;
    Ok(true)
}

fn close_popout(app: &AppHandle, label: &str) -> Result<(), String> {
    // A tab closed while its page is in a popout takes the popout with it.
    if let Some(popout) = app.get_window(&popout_window_label(label)) {
        popout.destroy().map_err(|error| error.to_string())?;
    }
    Ok(())
}

/// Close one child page and hand a transient native failure to the bounded
/// recovery owner. Every public close path uses this boundary, including a
/// renderer tab dismissal that cannot await its own IPC result.
pub(super) fn close_page_or_schedule(
    app: &AppHandle,
    state: &BrowserState,
    label: &str,
    owner: CloseRetryOwner,
) -> Result<bool, String> {
    recover_close(
        || match owner {
            CloseRetryOwner::Reload => close_page_for_reload(app, state, label),
            _ => close_page(app, state, label),
        },
        || schedule_release_retry(app, state, label, owner),
    )
}

fn recover_close<T>(
    close: impl FnOnce() -> Result<T, String>,
    schedule: impl FnOnce(),
) -> Result<T, String> {
    match close() {
        Ok(result) => Ok(result),
        Err(error) => {
            schedule();
            Err(error)
        }
    }
}

fn close_before_forget<T>(
    tabs: &Mutex<HashMap<String, T>>,
    label: &str,
    close: impl FnOnce() -> Result<(), String>,
) -> Result<bool, String> {
    let known = tabs
        .lock()
        .map_err(|_| "Browser state is unavailable.".to_owned())?
        .contains_key(label);
    if !known {
        return Ok(false);
    }
    close()?;
    Ok(tabs
        .lock()
        .map_err(|_| "Browser state is unavailable.".to_owned())?
        .remove(label)
        .is_some())
}

/// Close one tab page, first unregistering what WebKit would otherwise keep
/// alive after the page is gone.
pub(super) fn close_webview(webview: &tauri::Webview) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    super::passwords::page::detach(webview);
    webview.close().map_err(|error| error.to_string())
}

/// Close a tab's page and forget its state. False if it was not open.
pub(super) fn close_page(
    app: &AppHandle,
    state: &BrowserState,
    label: &str,
) -> Result<bool, String> {
    let known = close_before_forget(&state.tabs, label, || {
        if let Some(webview) = app.get_webview(label) {
            close_webview(&webview)?;
        }
        Ok(())
    })?;
    if !known {
        state.cancel_pending_person_page(label);
        return Ok(false);
    }
    if let Some(profile) = app.try_state::<BrowserProfile>() {
        profile.forget_tab(label);
    }
    state.forget_lifecycle(label);
    clear_release_retry(state, label);
    Ok(true)
}

/// Retry the complete tab-close action without cancelling the retry that owns
/// the terminal event. A failed popout destroy remains recoverable even after
/// the page itself closed successfully.
pub(super) fn close_tab_from_retry(
    app: &AppHandle,
    state: &BrowserState,
    label: &str,
) -> Result<bool, String> {
    let closed = close_page_from_retry(app, state, label)?;
    close_popout(app, label)?;
    Ok(closed)
}

/// Close a page from the retry worker while preserving its owner until the
/// worker emits one terminal outcome.
pub(super) fn close_page_from_retry(
    app: &AppHandle,
    state: &BrowserState,
    label: &str,
) -> Result<bool, String> {
    let known = close_before_forget(&state.tabs, label, || {
        if let Some(webview) = app.get_webview(label) {
            close_webview(&webview)?;
        }
        Ok(())
    })?;
    if !known {
        return Ok(false);
    }
    if let Some(profile) = app.try_state::<BrowserProfile>() {
        profile.forget_tab(label);
    }
    state.forget_lifecycle(label);
    Ok(true)
}

/// Session and connection callbacks run on daemon reader threads and must not
/// wait for WebKit. A hidden agent page has no person-facing owner, so enqueue
/// its native close now. A shown page belongs to the person after its chat
/// ends and remains open until its normal pane lifecycle releases it.
pub(crate) fn release_hidden_agent_page(app: &AppHandle, label: &str) {
    let (work_app, work_label) = (app.clone(), label.to_owned());
    let scheduled = app.run_on_main_thread(move || {
        let state = work_app.state::<BrowserState>();
        if !state.is_visible(&work_label) {
            let _ = close_page_or_schedule(
                &work_app,
                &state,
                &work_label,
                CloseRetryOwner::PageRelease,
            );
        }
    });
    if scheduled.is_err() {
        let state = app.state::<BrowserState>();
        if !state.is_visible(label) {
            schedule_release_retry(app, &state, label, CloseRetryOwner::PageRelease);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{close_before_forget, recover_close};
    use std::collections::HashMap;
    use std::sync::Mutex;

    #[test]
    fn a_failed_close_keeps_the_tab_tracked_for_retry() {
        let tabs = Mutex::new(HashMap::from([("browser-1".to_owned(), ())]));

        assert_eq!(
            close_before_forget(&tabs, "browser-1", || Err("close failed".to_owned())),
            Err("close failed".to_owned())
        );
        assert!(tabs.lock().unwrap().contains_key("browser-1"));
        assert_eq!(close_before_forget(&tabs, "browser-1", || Ok(())), Ok(true));
        assert!(!tabs.lock().unwrap().contains_key("browser-1"));
    }

    #[test]
    fn every_failed_close_hands_its_still_tracked_page_to_recovery() {
        let scheduled = std::sync::atomic::AtomicBool::new(false);

        assert_eq!(
            recover_close(
                || Err::<(), _>("close failed".to_owned()),
                || scheduled.store(true, std::sync::atomic::Ordering::Release),
            ),
            Err("close failed".to_owned())
        );
        assert!(scheduled.load(std::sync::atomic::Ordering::Acquire));
    }
}
