//! Draw on the screen while asking about it, so the voice sees what is meant.
//!
//! ```text
//!   hold the voice key -> (0.3s) -> a clear layer appears over the display under the pointer
//!   drag on it         -> a glowing line in the app's primary color
//!   lift (or release)  -> the whole display, with the line on it, goes to the live voice,
//!                         a copy is saved under ~/exec/overlay-drawings for the coding agent, the line goes
//!   no drag            -> nothing is captured and nothing is sent
//! ```
//!
//! Hands-free calls do not draw. The layer is only up while the key is held, and the key release
//! that follows a drawing waits until its picture has been sent, so the voice has the picture
//! before it is told the question is over.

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
mod view;

use tauri::AppHandle;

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
pub fn on_ptt_started(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    flow::Controller::of(app).dispatch(machine::Event::KeyDown);
    #[cfg(not(target_os = "macos"))]
    let _ = app;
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
