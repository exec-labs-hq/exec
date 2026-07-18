//! Dock-tracking bottom-center positioner for the overlay pill (report §5.1).
//!
//! Why: the pill must sit 16 logical px above the Dock/taskbar on whichever
//! display the user is working on. Get this wrong and it hides behind the Dock
//! or strands itself on a monitor nobody is looking at.
//! How it fits: main.rs window/display events + `panel::resize_overlay` →
//! `position_overlay()` → tauri monitor + set_position APIs.
//!
//! Plain English: this file is pure "where should the pill go?" math. It asks
//! the OS which screen the mouse pointer is on, how much of that screen is
//! usable (the OS already subtracts the Dock/taskbar for us), looks up how big
//! the pill should be for the current situation, and slides the window to the
//! bottom-center of that usable area. No background work, no memory — every
//! call re-measures from scratch.

use tauri::{LogicalPosition, Manager, Monitor, WebviewWindow};

// --- per-state pill sizes (report §5.1) --------------------------------------

/// Logical (not physical) pixel size of the pill for one FSM state string.
///
/// Input strings are the `SessionState` serde names (`snake_case` of
/// [`crate::state::SessionState`]) plus `"dormant"`, which the UI uses for the
/// pre-summon S0/S1 dot before any session exists. Logical px means the same
/// numbers work on retina and non-retina displays — never multiply by the
/// scale factor yourself, tauri does it when applying `LogicalSize`.
pub fn size_for(state: &str) -> (f64, f64) {
    match state {
        // Pre-summon dot / warm-idle daemon: barely-there presence.
        "dormant" | "idle" => (48.0, 32.0),
        // The overlay now renders the shared Capsule composer, so visible
        // states share its full composer width/height instead of the old slim
        // pill dimensions.
        "listening" | "ptt_capture" | "handsfree_locked" | "speaking" | "thinking" => {
            (760.0, 144.0)
        }
        // Temporary room above the controls for the compact model popover.
        "model_picker" => (760.0, 320.0),
        // Tool rows + HITL gates can add a footer below the capsule controls.
        "acting" => (760.0, 208.0),
        // The error footer needs room for the exact message + settings action.
        "error" => (760.0, 184.0),
        // Backgrounded work: overlay is hidden, so shrink to the dot; the size
        // only matters for the collapse animation on the way out.
        "background" => (48.0, 32.0),
        // Unknown state → listening size: a new FSM state that we forgot to
        // size must show up big and obvious, not vanish into a 0×0 window.
        _ => (760.0, 144.0),
    }
}

// --- placement ----------------------------------------------------------------

/// Move the pill to bottom-center of the display the cursor is on, sized for
/// `state`: `x = (work.w − w) / 2`, `y = work_bottom − 16 − h` (report §5.1).
///
/// Uses the monitor **work area**, which already excludes the Dock/taskbar —
/// so Dock auto-hide/resize is handled simply by calling this again and
/// re-reading it. Dock-relative positioning is a live, reactive computation,
/// not a constant: the integrator must re-run this on every display change,
/// resolution change, and Dock resize (main.rs hooks the window/display
/// events); nothing here caches.
///
/// Multi-display: the pill follows the **cursor's** monitor (report §5.1),
/// falling back to the window's current monitor, then the primary one, so a
/// missing cursor position (e.g. secure input) never leaves the pill unplaced.
/// Never panics: on any API failure it logs and leaves the window where it is.
pub fn position_overlay(win: &WebviewWindow, state: &str) {
    let Some(monitor) = monitor_under_cursor(win) else {
        // Headless/CI or display mid-reconfigure: better to stay put than crash.
        eprintln!("[overlay] position_overlay: no monitor found, leaving window as-is");
        return;
    };

    let (w, h) = size_for(state);

    // Work area comes back in physical px; convert to logical BEFORE doing the
    // math. Retina pitfall: mixing physical work-area numbers with logical
    // sizes puts the pill half off-screen at 2× scale.
    let scale = monitor.scale_factor();
    let area_pos = monitor.work_area().position.to_logical::<f64>(scale);
    let area_size = monitor.work_area().size.to_logical::<f64>(scale);

    // Bottom-center, 16 px breathing room above the Dock/taskbar edge.
    let x = area_pos.x + (area_size.width - w) / 2.0;
    let y = area_pos.y + area_size.height - 16.0 - h;

    if let Err(e) = win.set_position(LogicalPosition::new(x, y)) {
        // A failed move is cosmetic; the session must keep running.
        eprintln!("[overlay] set_position failed: {e}");
    }
}

/// Pick the monitor to place the pill on: cursor's monitor first (report §5.1
/// multi-display rule — the pill appears where the user is looking), then the
/// window's current monitor, then the primary. `Option` (a maybe-value) covers
/// the headless case where no display exists at all.
fn monitor_under_cursor(win: &WebviewWindow) -> Option<Monitor> {
    let app = win.app_handle();
    if let Ok(pos) = app.cursor_position() {
        if let Ok(Some(m)) = app.monitor_from_point(pos.x, pos.y) {
            return Some(m);
        }
    }
    if let Ok(Some(m)) = win.current_monitor() {
        return Some(m);
    }
    win.primary_monitor().ok().flatten()
}
