//! The floating window itself: created once, shown without taking focus, placed on a screen.

use std::time::Duration;

use tauri::webview::WebviewWindowBuilder;
use tauri::{
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, Monitor, WebviewUrl, WebviewWindow,
    WindowEvent,
};

use super::placement::{logical_area, place, Area};
use super::state::{CompanionState, CompanionStore};
use super::{COMPANION_LABEL, STATE_EVENT};

/// How long the window stays up for the pill's fade out (`--duration-medium`, plus a margin), so the fade is seen to its end.
const EXIT: Duration = Duration::from_millis(220);

/// Logical size. Fits `Teaching 40 of 40` alongside agent, model, stop, mute, and end controls plus 8pt inset.
pub(super) const WIDTH: f64 = 388.0;
pub(super) const HEIGHT: f64 = 64.0;

pub(super) fn area_of(monitor: &Monitor) -> Area {
    let work = monitor.work_area();
    let position = (work.position.x, work.position.y);
    logical_area(
        position,
        (work.size.width, work.size.height),
        monitor.scale_factor(),
    )
}

/// The screen the person is looking at: the one under the pointer, else the main one.
///
/// `cursor_position` reports pixels scaled by the main screen's density, while `monitor_from_point`
/// compares against screen bounds in points. Asked as given, the lookup misses on a dense main
/// screen and quietly answers "the main screen", so the point is brought back to points first.
fn current_monitor(app: &AppHandle) -> Option<Monitor> {
    let primary = app.primary_monitor().ok().flatten();
    let density = primary.as_ref().map_or(1.0, Monitor::scale_factor);
    let under_pointer = app.cursor_position().ok().and_then(|at| {
        app.monitor_from_point(at.x / density, at.y / density)
            .ok()
            .flatten()
    });
    under_pointer.or(primary)
}

fn build(app: &AppHandle) -> Result<WebviewWindow, String> {
    // Why these flags: it must sit above other apps and follow the person across Spaces, never
    // become the key window (so typing in another app is never interrupted), and still react to a
    // first click, because the app behind it is the one that is active.
    let window =
        WebviewWindowBuilder::new(app, COMPANION_LABEL, WebviewUrl::App("/companion/".into()))
            .title("Baymax")
            .inner_size(WIDTH, HEIGHT)
            .decorations(false)
            .transparent(true)
            .shadow(false)
            .resizable(false)
            .always_on_top(true)
            .visible_on_all_workspaces(true)
            .skip_taskbar(true)
            .focusable(false)
            .focused(false)
            .accept_first_mouse(true)
            .visible(false)
            .build()
            .map_err(|error| error.to_string())?;
    super::panel::make_non_activating(app, &window);
    let remember = window.clone();
    window.on_window_event(move |event| {
        if crate::qa::isolated() {
            return;
        }
        if let WindowEvent::Moved(at) = event {
            let at = at.to_logical::<f64>(remember.scale_factor().unwrap_or(1.0));
            if let Some(store) = remember.app_handle().try_state::<CompanionStore>() {
                store.remember_position((at.x.round() as i32, at.y.round() as i32));
            }
        }
    });
    Ok(window)
}

fn move_into_place(app: &AppHandle, window: &WebviewWindow, store: &CompanionStore) {
    let Some(monitor) = current_monitor(app) else {
        return;
    };
    let size = (WIDTH as i32, HEIGHT as i32);
    let screens: Vec<Area> = app
        .available_monitors()
        .unwrap_or_default()
        .iter()
        .map(area_of)
        .collect();
    let (x, y) = place(store.position(), size, &screens, area_of(&monitor));
    let _ = window.set_size(LogicalSize::new(WIDTH, HEIGHT));
    let _ = window.set_position(LogicalPosition::new(x, y));
}

/// Show the pill with this state, creating its window the first time.
pub(super) fn show(
    app: &AppHandle,
    store: &CompanionStore,
    state: &CompanionState,
) -> Result<(), String> {
    let window = match app.get_webview_window(COMPANION_LABEL) {
        Some(window) => window,
        None => build(app)?,
    };
    // A hide still waiting out its fade is cancelled: the call is back.
    store.next_shown();
    let was_visible = window.is_visible().unwrap_or(false);
    if !was_visible {
        if crate::qa::isolated() {
            crate::qa::show_isolated(app, COMPANION_LABEL)?;
        } else {
            move_into_place(app, &window, store);
            window.show().map_err(|error| error.to_string())?;
        }
    }
    let _ = app.emit_to(COMPANION_LABEL, STATE_EVENT, Some(state));
    Ok(())
}

/// Hide the pill. The window is kept so the next call shows it at once.
pub(super) fn hide(app: &AppHandle, store: &CompanionStore) {
    if !crate::qa::isolated() {
        store.save_position();
    }
    if let Some(window) = app.get_webview_window(COMPANION_LABEL) {
        // An open menu is closed with the call, so the next one starts at the pill's own size.
        if store.menu_open() {
            let _ = super::menu::resize(app, store, 0);
        }
        let _ = app.emit_to(
            COMPANION_LABEL,
            STATE_EVENT,
            Option::<&CompanionState>::None,
        );
        // The page fades the pill out on this, so the window stays up for the fade. If the call comes
        // back meanwhile (`show` counted again), the window is left where it is.
        let turn = store.next_shown();
        let app = app.clone();
        std::thread::spawn(move || {
            std::thread::sleep(EXIT);
            let overtaken = app
                .try_state::<CompanionStore>()
                .is_none_or(|store| store.latest_shown() != turn);
            if !overtaken {
                let _ = window.hide();
            }
        });
    }
}

const _: () = assert!(WIDTH >= 384.0);
