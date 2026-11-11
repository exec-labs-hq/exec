//! The two places a lesson is drawn: over the screen, and on the Stage.
//!
//! The overlay is one transparent window per display, sitting exactly on it, that never takes a
//! click and never takes focus. The Stage is an ordinary window with the Board in it. Both load
//! the same page and receive the same scene events, so a lesson looks the same in either.

use tauri::webview::WebviewWindowBuilder;
use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, WebviewUrl, WebviewWindow};

use crate::screen::frames::Frame;

pub(crate) const STAGE_LABEL: &str = "teach-stage";
const OVERLAY_PREFIX: &str = "teach-overlay-";
const STAGE_WIDTH: f64 = 760.0;
const STAGE_HEIGHT: f64 = 560.0;

pub(crate) fn overlay_label(display_id: u32) -> String {
    format!("{OVERLAY_PREFIX}{display_id}")
}

fn is_overlay(label: &str) -> bool {
    label.starts_with(OVERLAY_PREFIX)
}

/// The overlay for the display `frame` was taken on, placed on it, or `None` when that display has
/// moved or gone since: marks drawn from old coordinates would land in the wrong place.
#[cfg(target_os = "macos")]
pub(crate) fn overlay_for(app: &AppHandle, frame: &Frame) -> Result<Option<WebviewWindow>, String> {
    let still_there = crate::screen::display::all()
        .into_iter()
        .any(|d| d.id == frame.display_id && d.rect == frame.display);
    if !still_there {
        return Ok(None);
    }
    let label = overlay_label(frame.display_id);
    let window = match app.get_webview_window(&label) {
        Some(window) => window,
        None => build_overlay(app, &label)?,
    };
    let rect = frame.display;
    window
        .set_position(LogicalPosition::new(rect.x, rect.y))
        .map_err(|e| e.to_string())?;
    window
        .set_size(LogicalSize::new(rect.width, rect.height))
        .map_err(|e| e.to_string())?;
    if !window.is_visible().unwrap_or(false) {
        window.show().map_err(|e| e.to_string())?;
    }
    Ok(Some(window))
}

#[cfg(not(target_os = "macos"))]
pub(crate) fn overlay_for(
    _app: &AppHandle,
    _frame: &Frame,
) -> Result<Option<WebviewWindow>, String> {
    Ok(None)
}

fn build_overlay(app: &AppHandle, label: &str) -> Result<WebviewWindow, String> {
    // Why these flags: it must sit above other apps and follow the person across Spaces, never become
    // the key window, and let every click through to what is underneath.
    let window = WebviewWindowBuilder::new(
        app,
        label,
        WebviewUrl::App("/teach/?surface=overlay".into()),
    )
    .title("Exec lesson overlay")
    .decorations(false)
    .transparent(true)
    .shadow(false)
    .resizable(false)
    .always_on_top(true)
    .visible_on_all_workspaces(true)
    .skip_taskbar(true)
    .focusable(false)
    .focused(false)
    .visible(false)
    .build()
    .map_err(|e| e.to_string())?;
    window
        .set_ignore_cursor_events(true)
        .map_err(|e| e.to_string())?;
    crate::companion::panel::make_non_activating(app, &window);
    Ok(window)
}

/// The Stage, shown without taking focus from what the person is doing.
pub(crate) fn stage(app: &AppHandle) -> Result<WebviewWindow, String> {
    if let Some(window) = app.get_webview_window(STAGE_LABEL) {
        show_stage(app, &window)?;
        return Ok(window);
    }
    let plan = crate::qa::new_window_plan(crate::qa::isolated());
    let mut builder = WebviewWindowBuilder::new(
        app,
        STAGE_LABEL,
        WebviewUrl::App("/teach/?surface=stage".into()),
    )
    .title("Exec")
    .title_bar_style(tauri::TitleBarStyle::Overlay)
    .hidden_title(true)
    .inner_size(STAGE_WIDTH, STAGE_HEIGHT)
    .min_inner_size(480.0, 360.0)
    .resizable(true)
    .always_on_top(true)
    .focused(false)
    .visible(false);
    if plan.center {
        builder = builder.center();
    }
    if !plan.focusable {
        builder = builder.focusable(false);
    }
    let window = builder.build().map_err(|e| e.to_string())?;
    show_stage(app, &window)?;
    Ok(window)
}

fn show_stage(app: &AppHandle, window: &WebviewWindow) -> Result<(), String> {
    if crate::qa::isolated() {
        return crate::qa::show_isolated(app, STAGE_LABEL);
    }
    if !window.is_visible().unwrap_or(false) {
        window.show().map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Hide every overlay. They are kept so the next lesson shows at once.
pub(crate) fn hide_overlays(app: &AppHandle) {
    for (label, window) in app.webview_windows() {
        if is_overlay(&label) {
            let _ = window.hide();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn overlays_are_named_by_display_and_recognised_by_that_name_alone() {
        assert_eq!(overlay_label(7), "teach-overlay-7");
        assert!(is_overlay(&overlay_label(7)));
        assert!(!is_overlay(STAGE_LABEL) && !is_overlay("console") && !is_overlay("companion"));
    }
}
