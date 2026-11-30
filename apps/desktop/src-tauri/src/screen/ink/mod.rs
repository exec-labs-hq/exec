//! Attach what the person marks on the screen to a voice question.
//! A held talk key arms the overlay. Magic Pencil marks the display, while Select Area
//! captures only the dragged rectangle. Releasing the key waits briefly for image delivery.

mod area;
pub mod drawing;
pub mod machine;
pub mod store;
pub mod stroke;
pub mod style;

#[cfg(target_os = "macos")]
mod context;
#[cfg(target_os = "macos")]
mod deliver;
#[cfg(target_os = "macos")]
pub(crate) mod flow;
#[cfg(target_os = "macos")]
mod hold;
#[cfg(target_os = "macos")]
mod overlay;
#[cfg(target_os = "macos")]
mod paint;
#[cfg(target_os = "macos")]
pub(super) mod render;
#[cfg(target_os = "macos")]
mod tool_picker;
#[cfg(target_os = "macos")]
mod view;

use serde::{Deserialize, Serialize};
use tauri::AppHandle;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ScreenTool {
    #[default]
    Pencil,
    Area,
}

pub use drawing::Drawing;

/// The voice key went down. Anything held back from the last press goes out first.
pub fn on_ptt_down(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    if let Some(controller) = flow::Controller::existing(app) {
        controller.pressed();
    }
    #[cfg(not(target_os = "macos"))]
    let _ = app;
}

/// Push-to-talk really started, so a drawing may follow if the key stays down.
pub fn on_ptt_started(app: &AppHandle, tool: ScreenTool) {
    #[cfg(target_os = "macos")]
    flow::Controller::of(app).dispatch(machine::Event::KeyDown(tool));
    #[cfg(not(target_os = "macos"))]
    let _ = (app, tool);
}

/// The voice key came up. `finish` is the release itself: it runs at once, or after the picture of
/// a drawing has been sent.
pub fn on_ptt_released(app: &AppHandle, finish: impl FnOnce() + Send + 'static) {
    #[cfg(target_os = "macos")]
    if let Some(controller) = flow::Controller::existing(app) {
        controller.released(Box::new(finish));
        return;
    }
    let _ = app;
    finish();
}

/// Escape, or the call ended: drop any drawing and take the layer away.
pub fn cancel(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    if let Some(controller) = flow::Controller::existing(app) {
        controller.cancel();
    }
    #[cfg(not(target_os = "macos"))]
    let _ = app;
}

/// A hands-free reply retired this and earlier pictures. A newer gesture stays available.
pub fn retire_replied_drawing(app: &AppHandle, cutoff: std::time::Instant) {
    #[cfg(target_os = "macos")]
    if let Some(controller) = flow::Controller::existing(app) {
        controller.retire_replied_drawing(cutoff);
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (app, cutoff);
}

/// The picture drawn on for the question now being handed to the coding agent, once.
pub fn take_drawing(app: &AppHandle) -> Option<Drawing> {
    #[cfg(target_os = "macos")]
    return flow::Controller::existing(app).and_then(|controller| controller.take_drawing());
    #[cfg(not(target_os = "macos"))]
    {
        let _ = app;
        None
    }
}
