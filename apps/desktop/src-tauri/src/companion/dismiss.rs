//! Closing the open menu when the person clicks anywhere else.
//!
//! The pill is a panel that never becomes the key window, so the system never tells it that focus
//! moved, and a click in another app or in the Console never reaches its page. A menu that only
//! closed from its own button would stay open over whatever the person went on to do.
//!
//! So while a menu is open the shell watches the mouse buttons itself, which needs no permission,
//! and says "dismiss" to the pill when a button goes down outside the window. A click inside the
//! window is the page's to judge: only it knows which of its parts are the menu.

use std::time::Duration;

use tauri::{AppHandle, Emitter, Manager};

use super::state::CompanionStore;
use super::{COMPANION_LABEL, DISMISS_EVENT};

/// How often the buttons are looked at. A click is held far longer than this.
const POLL: Duration = Duration::from_millis(25);

/// Shared with the move worker: pausing with the pointer held must not end a native drag.
pub(super) fn button_down() -> bool {
    mac::button_down()
}

/// Is the window's rectangle (left, top, width, height) around this point, all in screen points?
pub(super) fn contains(
    (left, top, width, height): (f64, f64, f64, f64),
    (x, y): (f64, f64),
) -> bool {
    x >= left && x < left + width && y >= top && y < top + height
}

#[cfg(target_os = "macos")]
mod mac {
    use core_graphics::event::CGEvent;
    use core_graphics::event_source::{CGEventSource, CGEventSourceStateID};

    /// `kCGEventSourceStateCombinedSessionState`, and the left and right `CGMouseButton`s.
    const COMBINED_SESSION: i32 = 0;
    const LEFT: u32 = 0;
    const RIGHT: u32 = 1;

    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGEventSourceButtonState(state: i32, button: u32) -> bool;
    }

    /// Is the left or right button down right now?
    pub fn button_down() -> bool {
        // SAFETY: both arguments are plain values and the call only reads the system's button state.
        unsafe {
            CGEventSourceButtonState(COMBINED_SESSION, LEFT)
                || CGEventSourceButtonState(COMBINED_SESSION, RIGHT)
        }
    }

    /// Where the pointer is, in the global points the window's position is in.
    pub fn pointer() -> Option<(f64, f64)> {
        let source = CGEventSource::new(CGEventSourceStateID::HIDSystemState).ok()?;
        let at = CGEvent::new(source).ok()?.location();
        Some((at.x, at.y))
    }
}

#[cfg(not(target_os = "macos"))]
mod mac {
    pub fn button_down() -> bool {
        false
    }
    pub fn pointer() -> Option<(f64, f64)> {
        None
    }
}

/// The window's rectangle in screen points.
fn window_rect(app: &AppHandle) -> Option<(f64, f64, f64, f64)> {
    let window = app.get_webview_window(COMPANION_LABEL)?;
    let scale = window.scale_factor().ok()?;
    let at = window.outer_position().ok()?.to_logical::<f64>(scale);
    let size = window.outer_size().ok()?.to_logical::<f64>(scale);
    Some((at.x, at.y, size.width, size.height))
}

/// Watch for a click outside the window until the menu changes or closes (`turn` is no longer the
/// latest), then say so once and stop.
pub(super) fn watch(app: &AppHandle, turn: u64) {
    let app = app.clone();
    std::thread::spawn(move || {
        let mut was_down = mac::button_down();
        loop {
            std::thread::sleep(POLL);
            let Some(store) = app.try_state::<CompanionStore>() else {
                return;
            };
            if store.latest_menu() != turn {
                return;
            }
            let down = mac::button_down();
            let pressed = down && !was_down;
            was_down = down;
            if !pressed {
                continue;
            }
            let outside = match (window_rect(&app), mac::pointer()) {
                (Some(rect), Some(point)) => !contains(rect, point),
                _ => false,
            };
            if outside {
                let _ = app.emit_to(COMPANION_LABEL, DISMISS_EVENT, ());
                return;
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::contains;

    #[test]
    fn a_point_on_the_window_is_inside_and_its_far_edges_are_not() {
        let window = (100.0, 200.0, 372.0, 300.0);
        assert!(contains(window, (100.0, 200.0)));
        assert!(contains(window, (471.9, 499.9)));
        assert!(!contains(window, (472.0, 300.0)));
        assert!(!contains(window, (300.0, 500.0)));
        assert!(!contains(window, (99.9, 300.0)));
        assert!(!contains(window, (300.0, 199.9)));
    }

    #[test]
    fn a_window_left_of_the_main_screen_still_counts_its_own_points() {
        assert!(contains((-1500.0, -98.0, 372.0, 64.0), (-1400.0, -60.0)));
        assert!(!contains((-1500.0, -98.0, 372.0, 64.0), (10.0, -60.0)));
    }
}
