//! Changing the pill window's height in one step.
//!
//! A menu opens above the pill by making the window taller and moving its top up. Done as two
//! calls (size, then position) the window is drawn once in between, with the pill a menu's height
//! away from where it was. On macOS the frame is set in one native call instead, in the system's own
//! coordinates, where the pill's bottom edge is the one thing that has to stay still.

use tauri::WebviewWindow;

use super::window::HEIGHT;

/// Change size and origin together so a compact tab never flashes in the expanded pill's center.
pub(super) fn place(
    window: &WebviewWindow,
    at: (i32, i32),
    size: (i32, i32),
) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        mac::place(window, at, size)
    }
    #[cfg(not(target_os = "macos"))]
    {
        window
            .set_size(tauri::LogicalSize::new(size.0, size.1))
            .map_err(|error| error.to_string())?;
        window
            .set_position(tauri::LogicalPosition::new(at.0, at.1))
            .map_err(|error| error.to_string())
    }
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn placed_bottom(bottom: f64, height: f64, old_top: f64, top: i32, next_height: i32) -> f64 {
    bottom + height + old_top - f64::from(top) - f64::from(next_height)
}

/// The window's new bottom edge in Cocoa's coordinates, which measure up from the bottom of the
/// screen. The pill's bottom edge is the window's own plus whatever menu was below the pill, and it
/// must not move; the new window then reaches below it by whatever menu is below it now.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn bottom_edge(frame_bottom: f64, before: (i32, i32), extra: i32, above: i32) -> f64 {
    let pill_bottom = frame_bottom + f64::from(before.0 - before.1);
    pill_bottom - f64::from(extra - above)
}

/// Make the window `HEIGHT + extra` tall, with `above` of the extra over the pill, keeping the pill
/// still. `before` is `(extra, above)` as it was, and `origin` is the pill's top-left corner in
/// screen points, which only the fallback needs.
pub(super) fn set(
    window: &WebviewWindow,
    before: (i32, i32),
    extra: i32,
    above: i32,
    origin: (i32, i32),
) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let _ = origin;
        mac::set(window, before, extra, above)
    }
    #[cfg(not(target_os = "macos"))]
    {
        use tauri::{LogicalPosition, LogicalSize};

        let _ = before;
        let width = window.outer_size().map_err(|e| e.to_string())?;
        let scale = window.scale_factor().map_err(|e| e.to_string())?;
        let width = width.to_logical::<f64>(scale).width;
        window
            .set_size(LogicalSize::new(width, HEIGHT + f64::from(extra)))
            .map_err(|error| error.to_string())?;
        window
            .set_position(LogicalPosition::new(origin.0, origin.1 - above))
            .map_err(|error| error.to_string())
    }
}

#[cfg(target_os = "macos")]
mod mac {
    use objc2::runtime::{AnyObject, Bool};
    use objc2::{msg_send, MainThreadMarker};
    use objc2_foundation::{NSPoint, NSRect, NSSize};
    use tauri::WebviewWindow;

    use super::HEIGHT;

    pub fn place(window: &WebviewWindow, at: (i32, i32), size: (i32, i32)) -> Result<(), String> {
        let _main_thread = MainThreadMarker::new().ok_or("Voice controls aren't available.")?;
        let scale = window.scale_factor().map_err(|error| error.to_string())?;
        let old = window
            .outer_position()
            .map_err(|error| error.to_string())?
            .to_logical::<f64>(scale);
        let pointer = window.ns_window().map_err(|error| error.to_string())?;
        if pointer.is_null() {
            return Err("Voice controls aren't available.".into());
        }
        // SAFETY: the live NSWindow pointer is used only on the main thread. The selectors take
        // and return NSRect values. Relative top-edge conversion works on negative-origin displays.
        unsafe {
            let object = &*pointer.cast::<AnyObject>();
            let frame: NSRect = msg_send![object, frame];
            let next = NSRect::new(
                NSPoint::new(
                    frame.origin.x + f64::from(at.0) - old.x,
                    super::placed_bottom(frame.origin.y, frame.size.height, old.y, at.1, size.1),
                ),
                NSSize::new(f64::from(size.0), f64::from(size.1)),
            );
            let _: () = msg_send![object, setFrame: next, display: Bool::YES];
        }
        Ok(())
    }

    pub fn set(
        window: &WebviewWindow,
        before: (i32, i32),
        extra: i32,
        above: i32,
    ) -> Result<(), String> {
        let _main_thread = MainThreadMarker::new().ok_or("That menu is not available.")?;
        let pointer = window.ns_window().map_err(|error| error.to_string())?;
        if pointer.is_null() {
            return Err("That menu is not available.".into());
        }
        // SAFETY: the pointer is the live NSWindow of `window`, and this runs on the main thread.
        // `frame` and `setFrame:display:` exist on every NSWindow and take and return an NSRect.
        unsafe {
            let object = &*pointer.cast::<AnyObject>();
            let frame: NSRect = msg_send![object, frame];
            let next = NSRect::new(
                NSPoint::new(
                    frame.origin.x,
                    super::bottom_edge(frame.origin.y, before, extra, above),
                ),
                NSSize::new(frame.size.width, HEIGHT + f64::from(extra)),
            );
            let _: () = msg_send![object, setFrame: next, display: Bool::YES];
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::{bottom_edge, placed_bottom};

    #[test]
    fn placing_a_compact_tab_changes_size_and_origin_in_one_coordinate_conversion() {
        assert_eq!(placed_bottom(100.0, 64.0, 736.0, 872, 28), 0.0);
        assert_eq!(placed_bottom(0.0, 28.0, 872.0, 24, 64), 812.0);
        // A display above the primary uses negative top coordinates.
        assert_eq!(placed_bottom(1200.0, 64.0, -364.0, -900, 28), 1772.0);
    }

    // Cocoa measures up from the bottom of the screen: a window at y = 100 has its bottom 100 up.

    #[test]
    fn a_menu_above_grows_the_window_upward_and_leaves_its_bottom_where_it_was() {
        assert_eq!(bottom_edge(100.0, (0, 0), 200, 200), 100.0);
    }

    #[test]
    fn a_menu_below_grows_the_window_downward_so_its_bottom_moves_down_by_the_menu() {
        assert_eq!(bottom_edge(100.0, (0, 0), 200, 0), -100.0);
    }

    #[test]
    fn giving_the_room_back_returns_the_window_to_where_it_began() {
        assert_eq!(bottom_edge(100.0, (200, 200), 0, 0), 100.0);
        // Below: the window's bottom was 200 under the pill's, so the pill's bottom is 200 above it.
        assert_eq!(bottom_edge(-100.0, (200, 0), 0, 0), 100.0);
    }

    #[test]
    fn swapping_sides_or_sizes_keeps_the_pill_still() {
        // Above by 200 to below by 120: the pill's bottom (100) stays, the window now reaches 120 under it.
        assert_eq!(bottom_edge(100.0, (200, 200), 120, 0), -20.0);
        // Above by 200 to above by 150: same bottom edge.
        assert_eq!(bottom_edge(100.0, (200, 200), 150, 150), 100.0);
    }
}
