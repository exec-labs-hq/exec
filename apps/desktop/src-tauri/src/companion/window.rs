//! One non-activating window for the idle launcher and the live call pill.

use std::time::Instant;

use tauri::webview::WebviewWindowBuilder;
use tauri::{AppHandle, Emitter, Manager, Monitor, WebviewUrl, WebviewWindow, WindowEvent};

use super::placement::{logical_area, Area};
use super::state::{CompanionState, CompanionStore};
use super::{COMPANION_LABEL, STATE_EVENT};

#[cfg(target_os = "macos")]
use super::menu_dispatch as dispatch;
#[path = "launcher_placement.rs"]
pub(super) mod launcher_placement;
#[path = "window_plan.rs"]
mod window_plan;
#[cfg(test)]
use window_plan::EXIT;
use window_plan::{decide_exit, plan_idle, settle_size, should_hide_now, ExitDecision, IdlePlan};
/// The 234 x 104 card plus its 8pt transparent inset on each side.
pub(super) const WIDTH: f64 = 250.0;
pub(super) const HEIGHT: f64 = 120.0;
/// The complete tab, including its Baymax face. No outer inset separates it from the screen edge.
pub(super) const LAUNCHER: (i32, i32) = (40, 32);
pub(super) const FULL: (i32, i32) = (WIDTH as i32, HEIGHT as i32);

pub(super) fn area_of(monitor: &Monitor) -> Area {
    let work = monitor.work_area();
    logical_area(
        (work.position.x, work.position.y),
        (work.size.width, work.size.height),
        monitor.scale_factor(),
    )
}

fn build(app: &AppHandle) -> Result<WebviewWindow, String> {
    let window =
        WebviewWindowBuilder::new(app, COMPANION_LABEL, WebviewUrl::App("/companion/".into()))
            .title("Exec Voice")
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
            super::corner_window::moved(&remember, *at);
        } else if let WindowEvent::ScaleFactorChanged { .. } = event {
            if let Some(store) = remember.app_handle().try_state::<CompanionStore>() {
                store.persist_after_move(remember.app_handle().clone(), false);
            }
        }
    });
    Ok(window)
}

fn display(
    app: &AppHandle,
    window: &WebviewWindow,
    store: &CompanionStore,
    size: (i32, i32),
) -> Result<(), String> {
    let visible = window.is_visible().unwrap_or(false);
    if !store.menu_open() {
        let scale = window.scale_factor().map_err(|error| error.to_string())?;
        let before = window
            .inner_size()
            .map_err(|error| error.to_string())?
            .to_logical::<i32>(scale);
        if !visible || (before.width, before.height) != size {
            let dragging = visible && store.user_moved() && super::dismiss::button_down();
            if dragging && !crate::qa::isolated() {
                // The controls can change size mid-drag, but must not fight the pointer's origin.
                let at = window
                    .outer_position()
                    .map_err(|error| error.to_string())?
                    .to_logical::<i32>(scale);
                super::frame::place(window, (at.x, at.y), size)?;
            } else {
                if visible && store.user_moved() {
                    super::corner_window::remember_current(window, store)?;
                }
                super::corner_window::apply(app, window, store, size, store.user_moved())?;
            }
        }
    }
    if !crate::qa::isolated() {
        window.show().map_err(|error| error.to_string())?;
    }
    Ok(())
}

/// Called off the OS callback, once the pointer is released and the move burst settles.
pub(super) fn settle(app: &AppHandle, infer_corner: bool) -> Result<bool, String> {
    let target = app.clone();
    on_main(app, move || {
        let store = target.state::<CompanionStore>();
        let Some(window) = target.get_webview_window(COMPANION_LABEL) else {
            return Ok(false);
        };
        if !window.is_visible().unwrap_or(false) || store.menu_open() {
            return Ok(false);
        }
        if super::dismiss::button_down() {
            return Ok(false);
        }
        let (state, launcher) = store.presentation();
        let corner = crate::voice_input::dictation::corner_active(&target);
        let full = crate::voice_input::dictation::corner_full(&target);
        let Some(size) = settle_size(state.is_some(), launcher, corner, full) else {
            return Ok(false);
        };
        if infer_corner {
            super::corner_window::remember_current(&window, &store)?;
        }
        super::corner_window::apply(&target, &window, &store, size, infer_corner)?;
        Ok(true)
    })
}

/// Geometry and panel operations are one bounded transaction on the native event thread.
pub(super) fn on_main<T: Send + 'static>(
    app: &AppHandle,
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    #[cfg(target_os = "macos")]
    return dispatch::run(
        objc2::MainThreadMarker::new().is_some(),
        |work| {
            app.run_on_main_thread(work)
                .map_err(|error| error.to_string())
        },
        work,
    );
    #[cfg(not(target_os = "macos"))]
    work()
}

fn present(
    app: &AppHandle,
    work: impl FnOnce() -> Result<bool, String> + Send + 'static,
) -> Result<(), String> {
    let show = on_main(app, work)?;
    // Isolated QA has its own bounded main-thread dispatcher and must run off that thread.
    if show && crate::qa::isolated() {
        crate::qa::show_isolated(app, COMPANION_LABEL)?;
    }
    Ok(())
}

pub(super) fn sync(app: &AppHandle) -> Result<(), String> {
    let result = sync_now(app);
    super::evict::arm(app);
    result
}

fn sync_now(app: &AppHandle) -> Result<(), String> {
    let target = app.clone();
    present(app, move || {
        let store = target.state::<CompanionStore>();
        let (state, launcher) = store.presentation();
        if let Some(state) = state {
            store.next_shown();
            let window = match target.get_webview_window(COMPANION_LABEL) {
                Some(window) => window,
                None => build(&target)?,
            };
            display(&target, &window, &store, FULL)?;
            target
                .emit_to(COMPANION_LABEL, STATE_EVENT, Some(state))
                .map_err(|error| error.to_string())?;
            return Ok(true);
        }
        idle(&target, &store, launcher)
    })
}

pub(super) fn hide(app: &AppHandle) {
    if app.get_webview_window(COMPANION_LABEL).is_none() {
        return;
    }
    let target = app.clone();
    let _ = on_main(app, move || {
        let store = target.state::<CompanionStore>();
        store.next_shown();
        let Some(window) = target.get_webview_window(COMPANION_LABEL) else {
            return Ok(());
        };
        if store.menu_open() {
            let _ = super::menu::resize(&target, &store, 0);
        }
        super::drag::finish(&target, &store, store.drag_feedback().revision);
        let _ = target.emit_to(COMPANION_LABEL, STATE_EVENT, Option::<CompanionState>::None);
        let (state, launcher) = store.presentation();
        let corner = crate::voice_input::dictation::corner_active(&target);
        let full = crate::voice_input::dictation::corner_full(&target);
        if should_hide_now(state.is_some(), launcher, corner, full) {
            let _ = window.hide();
        }
        Ok(())
    });
    super::evict::arm(app);
}

fn idle(app: &AppHandle, store: &CompanionStore, launcher: bool) -> Result<bool, String> {
    let turn = store.next_shown();
    let corner = crate::voice_input::dictation::corner_active(app);
    let full = crate::voice_input::dictation::corner_full(app);
    let existing = app.get_webview_window(COMPANION_LABEL);
    let (visible, width) = match &existing {
        Some(w) => {
            let scale = w.scale_factor().map_err(|e| e.to_string())?;
            let width = w
                .inner_size()
                .map_err(|e| e.to_string())?
                .to_logical::<i32>(scale)
                .width;
            (w.is_visible().unwrap_or(false), width)
        }
        None => (false, 0),
    };
    let plan = plan_idle(existing.is_some(), visible, width, launcher, corner, full);
    let window = match (existing, plan) {
        (_, IdlePlan::Absent) => return Ok(false),
        (Some(window), _) => window,
        (None, _) => build(app)?,
    };
    if store.menu_open() {
        super::menu::resize(app, store, 0)?;
    }
    app.emit_to(COMPANION_LABEL, STATE_EVENT, Option::<CompanionState>::None)
        .map_err(|e| e.to_string())?;
    let IdlePlan::WaitExit { deadline_after } = plan else {
        let size = if matches!(plan, IdlePlan::ShowFull { .. }) {
            FULL
        } else {
            LAUNCHER
        };
        display(app, &window, store, size)?;
        return Ok(true);
    };
    let deadline = Instant::now() + deadline_after;
    let target = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(deadline_after).await;
        let _ = tauri::async_runtime::spawn_blocking(move || {
            let native = target.clone();
            let _ = present(&target, move || {
                let store = native.state::<CompanionStore>();
                let (state, launcher) = store.presentation();
                let corner = crate::voice_input::dictation::corner_active(&native);
                let full = crate::voice_input::dictation::corner_full(&native);
                match decide_exit(
                    Instant::now(),
                    deadline,
                    turn,
                    store.latest_shown(),
                    state.is_some(),
                    launcher,
                    corner,
                    full,
                ) {
                    ExitDecision::ShowLauncher => {
                        display(&native, &window, &store, LAUNCHER).map(|()| true)
                    }
                    ExitDecision::HideWindow => {
                        window.hide().map(|()| false).map_err(|e| e.to_string())
                    }
                    ExitDecision::Pending(_) | ExitDecision::Stale => Ok(false),
                }
            });
        })
        .await;
    });
    Ok(false)
}

#[cfg(test)]
#[path = "window_dictation_tests.rs"]
mod window_dictation_tests;
