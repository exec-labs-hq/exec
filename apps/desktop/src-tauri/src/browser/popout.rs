//! Move one browser tab's webview into its own window and back.
//!
//! The tab's webview is *moved* (reparented), never recreated, so the page,
//! its scroll position, form input, and back/forward history survive the trip
//! both ways. The workspace tab stays where it was while the page is away, so
//! returning restores the exact layout the person left.
//!
//! ```text
//!   console tab ── browser_detach ──▶ popout window (same webview)
//!        ▲                                   │
//!        └── browser://reattach ◀── Back button or window ✕
//! ```

use serde::Serialize;
use tauri::webview::WebviewWindowBuilder;
use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl};

use super::{tab_webview, BrowserState};

pub(crate) const CONSOLE_WINDOW_LABEL: &str = "console";
const POPOUT_PREFIX: &str = "browser-popout-";

/// Payload of `browser://detached` and `browser://reattach`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
struct TabPayload<'a> {
    label: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    url: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    title: Option<&'a str>,
}

fn current_page(state: &BrowserState, label: &str) -> Option<(String, String)> {
    let tabs = state.tabs.lock().ok()?;
    let tab = tabs.get(label)?;
    let url = tab.current()?.to_owned();
    let title = if tab.title().is_empty() {
        url.clone()
    } else {
        tab.title().to_owned()
    };
    Some((url, title))
}

/// The one popout window a tab can own.
pub(crate) fn popout_window_label(tab_label: &str) -> String {
    format!("{POPOUT_PREFIX}{tab_label}")
}

/// The tab a popout window hosts, if `window_label` names a popout.
pub fn popout_tab_label(window_label: &str) -> Option<&str> {
    window_label
        .strip_prefix(POPOUT_PREFIX)
        .filter(|label| !label.is_empty())
}

/// The popout page: the console bundle in its standalone browser face.
fn popout_page(tab_label: &str, url: &str) -> Result<String, String> {
    let mut page = tauri::Url::parse("http://localhost/console.html").map_err(|e| e.to_string())?;
    page.query_pairs_mut()
        .append_pair("standalone_browser", url)
        .append_pair("browser_label", tab_label);
    Ok(format!("console.html?{}", page.query().unwrap_or_default()))
}

/// Open the tab in its own window, sized like the Exec window.
///
/// Async so window creation never runs inside the main thread's IPC handler.
#[tauri::command]
pub async fn browser_detach(
    app: AppHandle,
    state: State<'_, BrowserState>,
    label: String,
    url: Option<String>,
) -> Result<(), String> {
    if crate::qa::isolated() {
        return Err("Browser popouts are unavailable in isolated QA.".into());
    }
    state.check_access(&label)?;
    // A tab that is not on screen has no page (inactive panes release theirs), so there is nothing
    // to move: the window opens at the tab's saved address and creates the page itself.
    let webview = tab_webview(&app, &label).ok();
    let live_url = state
        .tabs
        .lock()
        .map_err(|_| "Browser state is unavailable.")?
        .get(&label)
        .and_then(|tab| tab.current().map(str::to_owned));
    let url = live_url.or(url).unwrap_or_default();
    let window_label = popout_window_label(&label);
    if let Some(existing) = app.get_window(&window_label) {
        let _ = existing.show();
        if !crate::qa::isolated() {
            let _ = existing.set_focus();
        }
        return Ok(());
    }

    let (width, height) = app
        .get_window(CONSOLE_WINDOW_LABEL)
        .and_then(|console| {
            let scale = console.scale_factor().ok()?;
            let size = console.inner_size().ok()?.to_logical::<f64>(scale);
            Some((size.width, size.height))
        })
        .unwrap_or((1320.0, 860.0));
    let popout = WebviewWindowBuilder::new(
        &app,
        &window_label,
        WebviewUrl::App(popout_page(&label, &url)?.into()),
    )
    .title("Exec Browser")
    .inner_size(width, height)
    .min_inner_size(640.0, 480.0)
    .center()
    .title_bar_style(tauri::TitleBarStyle::Overlay)
    .hidden_title(true)
    .build()
    .map_err(|e| e.to_string())?;

    // Move the page now, hidden, so no stale console geometry ever shows; the
    // popout's chrome sizes and shows it once its layout is measured.
    state.set_frozen(&label, false);
    if let Some(webview) = webview {
        let host = popout.as_ref().window();
        let moved = webview.hide().and_then(|()| webview.reparent(&host));
        if let Err(error) = moved {
            let _ = popout.destroy();
            return Err(error.to_string());
        }
    }
    let _ = app.emit_to(
        CONSOLE_WINDOW_LABEL,
        "browser://detached",
        TabPayload {
            label: &label,
            url: None,
            title: None,
        },
    );
    Ok(())
}

/// Bring the tab back into its workspace pane and close its popout window.
#[tauri::command]
pub async fn browser_reattach(app: AppHandle, label: String) -> Result<(), String> {
    return_to_console(&app, &label)
}

/// Move the page back to the console, hidden until its pane remounts, then
/// destroy the popout. Blocks on main-thread round trips, so call it from an
/// async command or a worker thread, never from inside a window callback.
pub fn return_to_console(app: &AppHandle, label: &str) -> Result<(), String> {
    let window_label = popout_window_label(label);
    let state = app.state::<BrowserState>();
    state.set_frozen(label, false);
    let page = current_page(&state, label);
    if let Some(webview) = app.get_webview(label) {
        // Only a page this popout actually hosts is moved; any other label is
        // left alone, so a stray call can never relocate an unrelated view.
        if webview.window().label() == window_label {
            let console = app
                .get_window(CONSOLE_WINDOW_LABEL)
                .ok_or("The Exec window is unavailable.")?;
            webview.hide().map_err(|e| e.to_string())?;
            webview.reparent(&console).map_err(|e| e.to_string())?;
        }
    }
    let _ = app.emit_to(
        CONSOLE_WINDOW_LABEL,
        "browser://reattach",
        TabPayload {
            label,
            url: page.as_ref().map(|(url, _)| url.as_str()),
            title: page.as_ref().map(|(_, title)| title.as_str()),
        },
    );
    if let Some(console) = app.get_window(CONSOLE_WINDOW_LABEL) {
        let _ = console.show();
        if !crate::qa::isolated() {
            let _ = console.set_focus();
        }
    }
    if let Some(popout) = app.get_window(&window_label) {
        popout.destroy().map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn popout_labels_round_trip_to_their_tab() {
        let window = popout_window_label("browser-abc_1");
        assert_eq!(popout_tab_label(&window), Some("browser-abc_1"));
    }

    #[test]
    fn only_popout_windows_name_a_tab() {
        assert_eq!(popout_tab_label("console"), None);
        assert_eq!(popout_tab_label("browser-popout-"), None);
    }

    #[test]
    fn popout_page_carries_the_tab_and_its_address() {
        let page = popout_page("browser-1", "https://a.test/x?y=1").unwrap();
        assert!(page.starts_with("console.html?"));
        assert!(page.contains("browser_label=browser-1"));
        assert!(page.contains("standalone_browser=https%3A%2F%2Fa.test%2Fx%3Fy%3D1"));
    }

    #[test]
    fn reattach_reads_the_current_url_and_title_of_the_popout_page() {
        let state = BrowserState::default();
        assert_eq!(current_page(&state, "browser-1"), None);
        let mut nav = crate::browser::nav_history::TabNav::default();
        nav.on_navigated("https://a.test/path");
        state.tabs.lock().unwrap().insert("browser-1".into(), nav);
        assert_eq!(
            current_page(&state, "browser-1"),
            Some(("https://a.test/path".into(), "https://a.test/path".into()))
        );
        state
            .tabs
            .lock()
            .unwrap()
            .get_mut("browser-1")
            .unwrap()
            .set_title("Page A");
        assert_eq!(
            current_page(&state, "browser-1"),
            Some(("https://a.test/path".into(), "Page A".into()))
        );
    }
}
