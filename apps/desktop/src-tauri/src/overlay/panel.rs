//! Overlay window setup: frosted-glass material + the NSPanel conversion stub.
//!
//! Why: the pill must look like a native HUD (translucent, no chrome) and —
//! the hard part — must float above everything WITHOUT ever taking keyboard
//! focus from the app the user is dictating into. Plain Tauri can't fully do
//! that on macOS yet; this file documents exactly what the real fix is
//! (report §13.1, the flagged week-1 risk) and ships the best fallback today.
//! How it fits: main.rs setup → `setup_overlay_window()` once per boot; the
//! §9 `resize_for` command → `resize_overlay()` on every FSM face change.
//!
//! Plain English: one function runs once when the app starts and paints the
//! pill's blurry-glass background. Another runs every time the pill changes
//! shape: it resizes the window and immediately re-centers it, in the same
//! breath as the web page's own animation, so the frame and its contents grow
//! together instead of one lagging the other. In between sits a placeholder
//! for a macOS-only trick we haven't built yet: turning the window into a
//! special "panel" that can appear over full-screen apps and never steals
//! your typing. Until that lands, the pill just stays always-on-top.

use tauri::{LogicalSize, WebviewWindow};

use super::positioner::{position_overlay, size_for};

// --- one-time window setup ----------------------------------------------------

/// One-time overlay styling, called from main.rs setup before first show:
/// applies the translucent HUD material (macOS vibrancy / Windows acrylic,
/// no-op elsewhere) and attempts the non-activating panel conversion (stubbed
/// — see [`convert_to_nonactivating_panel`]). Failures log and degrade to an
/// opaque window; they never abort boot, because a slightly-uglier pill still
/// works and an aborted boot doesn't.
pub fn setup_overlay_window(win: &WebviewWindow) {
    // The overlay UI now owns a pure black Astryx surface. Applying macOS
    // HudWindow vibrancy paints a gray native material behind it, which reads
    // as a rectangular backing around the pill.
    let _ = win;
    convert_to_nonactivating_panel(win);
}

/// Frosted-glass background, per OS. The webview body must stay transparent
/// (`background: transparent` in the overlay CSS) or this paints behind an
/// opaque page and nobody sees it.
#[allow(dead_code)]
fn apply_material(win: &WebviewWindow) {
    #[cfg(target_os = "macos")]
    {
        // HudWindow = the dark, high-contrast material system HUDs use (volume
        // bezel look) — matches the report's Wispr-Flow-class visual target.
        if let Err(e) = window_vibrancy::apply_vibrancy(
            win,
            window_vibrancy::NSVisualEffectMaterial::HudWindow,
            None,       // follow the window's active/inactive state
            Some(26.0), // clip the native vibrancy; otherwise a square HUD shows behind the CSS pill
        ) {
            eprintln!("[overlay] apply_vibrancy failed: {e}");
        }
    }
    #[cfg(target_os = "windows")]
    {
        // Acrylic ~= vibrancy on Windows; dark smoke tint keeps text readable.
        if let Err(e) = window_vibrancy::apply_acrylic(win, Some((18, 18, 18, 125))) {
            eprintln!("[overlay] apply_acrylic failed: {e}");
        }
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        // Linux/other: no compositor-blur API worth depending on; the CSS
        // fallback (semi-opaque background) carries the look instead.
        let _ = win;
    }
}

// --- NSPanel conversion (STUBBED — the report's #1 flagged risk) ---------------

/// Make the overlay a non-activating macOS panel — currently a no-op.
///
/// STUB — swap-in: `tauri-nspanel` (or a hand-rolled `objc2` shim), report
/// §13.1. What the real implementation must do to the overlay's NSWindow:
///
/// 1. Re-class it as `NSPanel` and set the `.nonactivatingPanel` style mask
///    bit, so clicking/tapping the pill NEVER activates our app — keyboard
///    focus stays in the editor/terminal the user is dictating into. This is
///    the whole product promise and the one thing plain Tauri cannot express.
/// 2. Raise the window level to `NSPopUpMenuWindowLevel` (`PopUpMenu`), above
///    normal windows and most system chrome.
/// 3. Set collection behavior `canJoinAllSpaces | fullScreenAuxiliary`, so the
///    pill follows the user across Spaces and shows over full-screen apps.
///
/// What changes when it lands: this becomes a `#[cfg(target_os = "macos")]`
/// call into the shim; `resize_overlay`/`position_overlay` keep working
/// unchanged because they only use size/position APIs the panel still honors.
///
/// Fallback shipping today: `tauri.conf.json` gives the window
/// `alwaysOnTop: true` + `focus: false` — pill floats and doesn't grab focus
/// on show, but clicking it still activates the app and it won't cover
/// full-screen apps. Acceptable for the week-1 spike; not for release.
fn convert_to_nonactivating_panel(win: &WebviewWindow) {
    // Loud breadcrumb on every boot so the missing spike can't be forgotten.
    eprintln!(
        "[overlay] STUB: NSPanel conversion not implemented — window '{}' runs as a plain \
         always-on-top window (no nonactivatingPanel, no fullScreenAuxiliary)",
        win.label()
    );
}

// --- resize handshake (§9 `resize_for`) ----------------------------------------

/// Resize the pill for an FSM state and immediately re-center it — the §9
/// `resize_for` handshake: the webview asks the core to resize so the native
/// frame and the CSS transition start on the same frame and animate together.
/// If the view resized itself the frame would lag a beat behind the content.
/// Size-then-position order matters: the bottom-center math depends on the
/// new height, so positioning first would leave the pill 16 px too low.
pub fn resize_overlay(win: &WebviewWindow, state: &str) {
    let (w, h) = size_for(state);
    if let Err(e) = win.set_size(LogicalSize::new(w, h)) {
        // Cosmetic failure; never let a resize error take down the session.
        eprintln!("[overlay] set_size failed: {e}");
    }
    position_overlay(win, state);
}
