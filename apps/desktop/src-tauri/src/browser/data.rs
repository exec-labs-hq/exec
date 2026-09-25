//! Clearing the local data (and history) of the browser profile in use.
//!
//! Each profile keeps its cookies, cache, and site data in a store of its own
//! (see `BROWSER_DATA_STORE_ID`), so clearing it never reaches another profile
//! or the person's Exec sign-in. wry's clear operates on a live webview's
//! store, so the work targets any open tab, as every tab is on the profile in
//! use, or briefly creates an invisible webview on its store when none is open.

use tauri::webview::WebviewBuilder;
use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, State, Webview, WebviewUrl};
use uuid::Uuid;

use super::profile::registry;
use super::{BrowserProfile, BrowserState};

const CONSOLE_WINDOW_LABEL: &str = "console";

/// Resolve any open browser tab's webview.
///
/// Every open tab is on the profile in use, so any one of them is a valid
/// handle for an operation on that profile's store, like clearing it. This
/// runs on the main thread, where a switch closes tabs, so the tabs cannot
/// change profile while it runs. The tab map is
/// the authoritative list of open browser labels, so it is the source of truth
/// rather than scanning every webview in the app.
fn first_browser_webview(app: &AppHandle, state: &BrowserState) -> Result<Option<Webview>, String> {
    let label = {
        let tabs = state
            .tabs
            .lock()
            .map_err(|_| "The built-in browser is unavailable.".to_owned())?;
        tabs.keys().next().cloned()
    };
    let Some(label) = label else { return Ok(None) };
    app.get_webview(&label)
        .map(Some)
        .ok_or_else(|| "The built-in browser is unavailable.".to_owned())
}

/// Run one store-scoped operation even when no browser tab is visible.
///
/// A temporary child webview is added with a zero-sized bounds and immediately
/// hidden. It uses the store of the profile in use, so a data clear affects
/// that profile's later tabs. The view is never inserted into `BrowserState`,
/// which keeps it out of navigation, MCP, and tab lifecycle state.
pub(crate) fn with_browser_store_webview<T>(
    app: &AppHandle,
    state: &BrowserState,
    data_store: [u8; 16],
    operation: impl FnOnce(&Webview) -> Result<T, String>,
) -> Result<T, String> {
    let selected = use_existing_or_temporary(first_browser_webview(app, state)?, || {
        temporary_store_webview(app, data_store)
    })?;
    let (webview, temporary) = match selected {
        StoreWebview::Existing(webview) => (webview, false),
        StoreWebview::Temporary(webview) => (webview, true),
    };
    let result = operation(&webview);
    if temporary {
        if let Err(error) = webview.close() {
            eprintln!("[browser] temporary data-store webview close failed: {error}");
        }
    }
    result
}

fn temporary_store_webview(app: &AppHandle, data_store: [u8; 16]) -> Result<Webview, String> {
    let console = app
        .get_webview_window(CONSOLE_WINDOW_LABEL)
        .ok_or_else(|| "The console window is unavailable.".to_owned())?;
    let label = format!("browser-store-{}", Uuid::new_v4().simple());
    let webview = console
        .as_ref()
        .window()
        .add_child(
            WebviewBuilder::new(
                &label,
                WebviewUrl::External(
                    tauri::Url::parse("about:blank").map_err(|error| error.to_string())?,
                ),
            )
            .data_store_identifier(data_store)
            .focused(false),
            LogicalPosition::new(0.0, 0.0),
            LogicalSize::new(0.0, 0.0),
        )
        .map_err(|error| error.to_string())?;
    if let Err(error) = webview.hide() {
        let _ = webview.close();
        return Err(error.to_string());
    }
    Ok(webview)
}

enum StoreWebview<T> {
    Existing(T),
    Temporary(T),
}

fn use_existing_or_temporary<T>(
    existing: Option<T>,
    create_temporary: impl FnOnce() -> Result<T, String>,
) -> Result<StoreWebview<T>, String> {
    match existing {
        Some(webview) => Ok(StoreWebview::Existing(webview)),
        None => create_temporary().map(StoreWebview::Temporary),
    }
}

/// Clear history, cookies, cache, and site data of the profile in use only.
/// Saved passwords are kept; they are managed on their own.
#[tauri::command]
pub fn browser_clear_data(app: AppHandle, state: State<'_, BrowserState>) -> Result<(), String> {
    // Held throughout: every tab and the store handle below are on this one.
    let Some(profiles) = app.try_state::<BrowserProfile>() else {
        return Err("Browser data is unavailable right now. Try again.".to_owned());
    };
    let active = profiles.active();
    with_browser_store_webview(&app, &state, active.data_store(), |webview| {
        webview
            .clear_all_browsing_data()
            .map_err(|error| error.to_string())
    })?;
    active
        .store()?
        .with(|connection| super::history::queries::clear(connection))?;
    // Its sign-ins are gone, so it is no longer in sync with Chrome.
    profiles
        .registry()?
        .with(|connection| registry::clear_synced(connection, active.id()))?;
    super::profile::commands::notify_changed(&app);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::use_existing_or_temporary;

    #[test]
    fn store_operation_creates_a_temporary_view_when_no_browser_tab_is_open() {
        let mut temporary_created = false;

        let selected = use_existing_or_temporary(None, || {
            temporary_created = true;
            Ok("temporary")
        });

        assert!(matches!(
            selected,
            Ok(super::StoreWebview::Temporary("temporary"))
        ));
        assert!(temporary_created);
    }

    #[test]
    fn store_operation_reuses_an_open_browser_view() {
        let selected = use_existing_or_temporary(Some("open"), || {
            Err("a temporary view should not be created".to_owned())
        });

        assert!(matches!(
            selected,
            Ok(super::StoreWebview::Existing("open"))
        ));
    }
}
