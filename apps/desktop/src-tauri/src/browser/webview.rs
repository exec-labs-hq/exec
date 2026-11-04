//! The `browser_*` Tauri commands that drive one child webview.
//!
//! Every command is panic-safe and returns `Result<_, String>`; a missing tab
//! or a poisoned lock is a recoverable error the UI surfaces, never a crash
//! across the FFI boundary. The commands never block: work that must run on the
//! main thread is handed to Tauri, which owns that scheduling.

use tauri::webview::{PageLoadEvent, WebviewBuilder};
use tauri::{
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, Position, Size, State, Url,
    WebviewUrl, Window,
};

use super::inspector::keep_detached;
use super::opening::rollback_failed_open;
use super::profile::BrowserProfile;
use super::retry::clear_release_retry;
use super::{BrowserState, BrowserSurfaceState, Rect, BROWSER_DATA_STORE_ID};

/// Safari's user agent. WKWebView's default omits the `Version/... Safari/...`
/// tokens, so sites treat the built-in browser as an unknown legacy engine and
/// serve degraded pages (Google serves its basic HTML search page). The OS and
/// WebKit parts are frozen at these values in real Safari, so this only adds
/// the tokens a real Safari on this engine sends.
pub(crate) const BROWSER_USER_AGENT: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) \
AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15";

/// Turn whatever the address bar sent into a webview-loadable URL.
///
/// Real search-versus-URL routing is the UI's job; here we only guarantee a
/// valid `http`/`https` target. A bare host becomes `https://host`, and a blank
/// address opens a blank page.
fn normalize_url(input: &str) -> Result<Url, String> {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return Url::parse("about:blank").map_err(|error| error.to_string());
    }
    if let Ok(url) = Url::parse(trimmed) {
        if matches!(url.scheme(), "http" | "https" | "about") {
            return Ok(url);
        }
    }
    Url::parse(&format!("https://{trimmed}")).map_err(|_| "That address is not valid.".to_owned())
}

/// Push the current navigation state of one tab to the UI. Best-effort: a
/// dropped event only costs a chrome refresh, never correctness.
fn emit_state(app: &AppHandle, label: &str, loading: bool) {
    let state = app.state::<BrowserState>();
    // Never publish an earlier account's private URL or title into the current console. One
    // atomic load, so this is safe in a WebKit callback.
    if !state.account_live(label) {
        return;
    }
    let Ok(mut tabs) = state.tabs.lock() else {
        return;
    };
    let Some(tab) = tabs.get_mut(label) else {
        return;
    };
    tab.set_loading(loading);
    let url = tab.current().unwrap_or_default().to_owned();
    let payload = BrowserSurfaceState {
        // Like any browser: the page's title, or its address until it has one.
        title: if tab.title().is_empty() {
            url.clone()
        } else {
            tab.title().to_owned()
        },
        url,
        loading,
        can_go_back: tab.can_go_back(),
        can_go_forward: tab.can_go_forward(),
    };
    let _ = app.emit(&format!("browser://{label}/state"), payload);
}

/// Record a committed main-frame navigation for a tab that is still open. A
/// late callback for a tab already closed must not recreate its entry.
fn record_navigation(app: &AppHandle, label: &str, url: &str) {
    let state = app.state::<BrowserState>();
    let Ok(mut tabs) = state.tabs.lock() else {
        return;
    };
    if let Some(nav) = tabs.get_mut(label) {
        nav.on_navigated(url);
    }
}

/// Look up the child webview a command targets. Only labels minted for a
/// browser tab resolve, so no browser command can ever reach an app window's
/// own webview.
pub(crate) fn tab_webview(app: &AppHandle, label: &str) -> Result<tauri::Webview, String> {
    let state = app.state::<BrowserState>();
    // A Task page belongs to the account it was captured for. A retained label from an earlier
    // account looks like a closed tab, and its page is reclaimed through the internal path.
    if let Err(error) = state.check_access(label) {
        super::reclaim::reclaim_account_page(app, label);
        return Err(error);
    }
    let known = state
        .tabs
        .lock()
        .map_err(|_| "Browser state is unavailable.")?
        .contains_key(label);
    known
        .then(|| app.get_webview(label))
        .flatten()
        .ok_or_else(|| "That browser tab is no longer open.".to_owned())
}

/// Whether `caller` is the window currently hosting `webview`.
///
/// A tab's webview lives in exactly one window at a time (the console, or its
/// popout). Only that window's chrome may size, show, or hide it, so a late
/// request from the window it just left can never hide or misplace the page.
pub(crate) fn hosts(caller: &Window, webview: &tauri::Webview) -> bool {
    webview.window().label() == caller.label()
}

pub(crate) fn place(webview: &tauri::Webview, rect: Rect) -> Result<(), String> {
    webview
        .set_position(LogicalPosition::new(rect.x, rect.y))
        .map_err(|error| error.to_string())?;
    webview
        .set_size(LogicalSize::new(rect.width, rect.height))
        .map_err(|error| error.to_string())
}

fn set_visible(webview: &tauri::Webview, visible: bool) -> Result<(), String> {
    if visible {
        webview.show()
    } else {
        webview.hide()
    }
    .map_err(|error| error.to_string())
}

/// Create the child webview bound to `label` inside the calling window,
/// positioned over the UI's hole. If the webview already exists and the caller
/// hosts it (a remounted pane, or a popout adopting a moved page), it is only
/// re-placed and shown, and its live state is re-sent to the new chrome. With `task`, a missing
/// page is created only for a pending person admission (see `owner.rs`), otherwise it is refused.
#[tauri::command]
pub fn browser_create(
    app: AppHandle,
    window: Window,
    state: State<'_, BrowserState>,
    label: String,
    url: String,
    rect: Rect,
    task: Option<bool>,
) -> Result<(), String> {
    super::reclaim::reclaim_stale_account_pages(&app);
    state.check_access(&label)?;
    let rect = super::page_zoom::to_logical(&app, &window, rect);
    if let Ok(webview) = tab_webview(&app, &label) {
        if !hosts(&window, &webview) {
            return Ok(());
        }
        place(&webview, rect)?;
        state.set_visible(&label, true);
        set_visible(&webview, state.should_show(&label))?;
        clear_release_retry(&state, &label);
        emit_state(&app, &label, false);
        return Ok(());
    }

    // A Task page is only adopted when it exists, or created once for a person admission native
    // issued. A page that closed is never recreated from the label a pane still holds.
    if task == Some(true) && !state.has_pending_person_page(&label) {
        return Err("That browser tab is no longer open.".to_owned());
    }
    open_page(
        &app,
        &window,
        &state,
        &label,
        normalize_url(&url)?,
        LogicalPosition::new(rect.x, rect.y).into(),
        LogicalSize::new(rect.width, rect.height).into(),
    )?;
    state.set_visible(&label, true);
    if !state.should_show(&label) {
        set_visible(&tab_webview(&app, &label)?, false)?;
    }
    clear_release_retry(&state, &label);
    Ok(())
}

/// The profile a page opens on now: the one in use.
fn current_profile(app: &AppHandle) -> (String, [u8; 16]) {
    app.try_state::<BrowserProfile>()
        .map(|profiles| {
            let active = profiles.active();
            (active.id().to_owned(), active.data_store())
        })
        .unwrap_or_else(|| (String::new(), BROWSER_DATA_STORE_ID))
}

/// Open tab `label`'s page at `target` in `window`, on the profile in use. Its
/// events stay with that profile: once another is in use they are dropped.
fn open_page(
    app: &AppHandle,
    window: &Window,
    state: &BrowserState,
    label: &str,
    target: Url,
    position: Position,
    size: Size,
) -> Result<(), String> {
    let (profile_id, data_store) = current_profile(app);
    {
        let mut tabs = state
            .tabs
            .lock()
            .map_err(|_| "Browser state is unavailable.")?;
        let nav = tabs.entry(label.to_owned()).or_default();
        nav.on_navigated(target.as_str());
        nav.set_profile_id(&profile_id);
    }

    let label = label.to_owned();
    let load_app = app.clone();
    let load_label = label.clone();
    let load_profile = profile_id.clone();
    let title_app = app.clone();
    let title_label = label.clone();
    let builder = WebviewBuilder::new(&label, WebviewUrl::External(target))
        // Every tab of a profile shares that profile's persistent cookie jar,
        // apart from the app's session store. See BROWSER_DATA_STORE_ID.
        .data_store_identifier(data_store)
        .user_agent(BROWSER_USER_AGENT)
        // Titles change after load too (YouTube sets its own), so the tab
        // follows every change. The loading bar keeps its current state.
        .on_document_title_changed(move |_, title| {
            let state = title_app.state::<BrowserState>();
            let loading = {
                let Ok(mut tabs) = state.tabs.lock() else {
                    return;
                };
                let Some(tab) = tabs.get_mut(&title_label) else {
                    return;
                };
                tab.set_title(&title);
                tab.loading()
            };
            emit_state(&title_app, &title_label, loading);
        })
        // Only the page load callback drives the address and history. WebKit
        // reports it for the main frame alone, with the committed (post
        // redirect) URL. The navigation callback also fires for every iframe,
        // so using it put ad and auth frame URLs in the address bar and left
        // the loading bar stuck on when a frame navigated after load.
        .on_page_load(move |webview, payload| match payload.event() {
            PageLoadEvent::Started => {
                record_navigation(&load_app, &load_label, payload.url().as_str());
                emit_state(&load_app, &load_label, true);
                // A sign-in submitted on the page just left may now be offered.
                super::passwords::on_page_load_started(&load_app, &load_label, &load_profile);
            }
            PageLoadEvent::Finished => {
                emit_state(&load_app, &load_label, false);
                super::history::record_page_load(
                    &load_app,
                    &webview,
                    &load_profile,
                    payload.url().to_string(),
                );
            }
        });
    // Carries the browser data store and the saved-password helper. Built on
    // the main thread (sync commands run there); if not, the tab still opens,
    // with the same store via `data_store_identifier` but without passwords.
    #[cfg(target_os = "macos")]
    let builder =
        match super::passwords::page::tab_configuration(app, &label, &profile_id, data_store) {
            Some(configuration) => builder.with_webview_configuration(configuration),
            None => {
                eprintln!(
                    "[browser] saved passwords are off for this tab (not on the main thread)"
                );
                builder
            }
        };

    let webview = match window.add_child(builder, position, size) {
        Ok(webview) => webview,
        Err(error) => {
            rollback_failed_open(state, &label);
            return Err(error.to_string());
        }
    };
    keep_detached(&webview);
    Ok(())
}

/// The viewport of an agent's tab until the person shows it. Page tools read
/// layout (visible text, element positions), so it needs a realistic size.
const AGENT_TAB_SIZE: (f64, f64) = (1280.0, 800.0);

/// Open tab `label` at `url` for an agent, hidden in the Console window until
/// the person shows it (`browser_create` then places and shows the page).
/// Main thread only: WebKit creates webviews there.
pub(crate) fn open_agent_tab(
    app: &AppHandle,
    label: &str,
    url: &str,
    owner: Option<exec_domain::orchestration::service::PersonalOwner>,
    fence: Option<super::AccountFence>,
) -> Result<(), String> {
    let window = app
        .get_window(super::popout::CONSOLE_WINDOW_LABEL)
        .ok_or_else(|| "The Exec window is not open.".to_owned())?;
    let state = app.state::<BrowserState>();
    let (width, height) = AGENT_TAB_SIZE;
    open_page(
        app,
        &window,
        &state,
        label,
        normalize_url(url)?,
        LogicalPosition::new(0.0, 0.0).into(),
        LogicalSize::new(width, height).into(),
    )?;
    // Hidden in the same main-thread turn it was added, so it never paints.
    set_visible(&tab_webview(app, label)?, false)?;
    state.set_visible(label, false);
    // The owner is recorded in the same turn as the agent claim, so no snapshot sees one without the other.
    if let Some(owner) = owner {
        state.capture_owner(label, owner, fence);
    }
    state.retain_for_agent(label);
    Ok(())
}

/// Navigate one known browser tab. Shared with the MCP bridge so there is one
/// URL validation and webview navigation path.
pub(crate) fn navigate(
    app: &AppHandle,
    state: &BrowserState,
    label: &str,
    url: &str,
) -> Result<(), String> {
    let known = state
        .tabs
        .lock()
        .map_err(|_| "Browser state is unavailable.")?
        .contains_key(label);
    if !known {
        return Err("That browser tab is no longer open.".to_owned());
    }
    let target = normalize_url(url)?;
    tab_webview(app, label)?
        .navigate(target)
        .map_err(|error| error.to_string())
}

/// Navigate the tab to a new address typed in the chrome.
#[tauri::command]
pub fn browser_navigate(
    app: AppHandle,
    state: State<'_, BrowserState>,
    label: String,
    url: String,
) -> Result<(), String> {
    navigate(&app, &state, &label, &url)
}

/// Move one step back, if the model says there is one.
#[tauri::command]
pub fn browser_back(
    app: AppHandle,
    state: State<'_, BrowserState>,
    label: String,
) -> Result<(), String> {
    state.check_access(&label)?;
    let armed = {
        let mut tabs = state
            .tabs
            .lock()
            .map_err(|_| "Browser state is unavailable.")?;
        tabs.get_mut(&label).is_some_and(|nav| nav.begin_back())
    };
    if armed {
        tab_webview(&app, &label)?
            .eval("history.back()")
            .map_err(|error| error.to_string())?;
    }
    Ok(())
}

/// Move one step forward, if the model says there is one.
#[tauri::command]
pub fn browser_forward(
    app: AppHandle,
    state: State<'_, BrowserState>,
    label: String,
) -> Result<(), String> {
    state.check_access(&label)?;
    let armed = {
        let mut tabs = state
            .tabs
            .lock()
            .map_err(|_| "Browser state is unavailable.")?;
        tabs.get_mut(&label).is_some_and(|nav| nav.begin_forward())
    };
    if armed {
        tab_webview(&app, &label)?
            .eval("history.forward()")
            .map_err(|error| error.to_string())?;
    }
    Ok(())
}

/// Reload the current page. A page keeps the profile it opened with, so after
/// a profile switch, reloading reopens it in place, at the same address, on
/// the profile now in use.
#[tauri::command]
pub fn browser_reload(
    app: AppHandle,
    state: State<'_, BrowserState>,
    label: String,
) -> Result<(), String> {
    let webview = tab_webview(&app, &label)?;
    let (url, opened_with) = {
        let tabs = state
            .tabs
            .lock()
            .map_err(|_| "Browser state is unavailable.")?;
        let nav = tabs
            .get(&label)
            .ok_or("That browser tab is no longer open.")?;
        (
            nav.current().unwrap_or("about:blank").to_owned(),
            nav.profile_id().to_owned(),
        )
    };
    if opened_with == current_profile(&app).0 {
        return webview.reload().map_err(|error| error.to_string());
    }
    let window = webview.window();
    let position = webview.position().map_err(|error| error.to_string())?;
    let size = webview.size().map_err(|error| error.to_string())?;
    let was_visible = state.is_visible(&label);
    let agent_owned = state.is_agent_owned(&label);
    super::closing::close_page_or_schedule(
        &app,
        &state,
        &label,
        super::retry::CloseRetryOwner::Reload,
    )?;
    open_page(
        &app,
        &window,
        &state,
        &label,
        normalize_url(&url)?,
        position.into(),
        size.into(),
    )?;
    if agent_owned {
        state.retain_for_agent(&label);
    }
    if was_visible {
        state.set_visible(&label, true);
        set_visible(&tab_webview(&app, &label)?, state.should_show(&label))?;
    }
    Ok(())
}

/// Reposition and resize the webview to match the UI's hole.
#[tauri::command]
pub fn browser_set_bounds(
    app: AppHandle,
    window: Window,
    label: String,
    rect: Rect,
) -> Result<(), String> {
    let webview = tab_webview(&app, &label)?;
    if !hosts(&window, &webview) {
        return Ok(());
    }
    place(&webview, super::page_zoom::to_logical(&app, &window, rect))
}

/// Show the webview only while its tab is the active pane; hide it otherwise so
/// the OS layer never floats over another tab or an overlay.
#[tauri::command]
pub fn browser_set_visible(
    app: AppHandle,
    window: Window,
    label: String,
    visible: bool,
) -> Result<(), String> {
    let state = app.state::<BrowserState>();
    let webview = tab_webview(&app, &label)?;
    if !hosts(&window, &webview) {
        return Ok(());
    }
    state.set_visible(&label, visible);
    set_visible(&webview, state.should_show(&label))?;
    if visible {
        clear_release_retry(&state, &label);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::BROWSER_USER_AGENT;

    #[test]
    fn user_agent_is_one_line_safari_on_webkit() {
        assert_eq!(
            BROWSER_USER_AGENT,
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 \
             (KHTML, like Gecko) Version/18.0 Safari/605.1.15"
        );
        assert!(!BROWSER_USER_AGENT.contains('\n'));
    }
}
