//! The caller window's WebView page zoom, and CSS-to-logical rect conversion.
//!
//! The UI measures its placeholder hole in CSS pixels. A child webview is placed in logical window
//! points. They differ by the parent `WKWebView.pageZoom` (1 CSS px = `pageZoom` points), which the
//! page itself cannot read: WebKit scales `innerWidth` and `outerWidth` alike. So native reads the
//! real factor from the parent view, never infers it, and converts here once for create and bounds.

use tauri::{AppHandle, Window};

use super::Rect;

/// Accept only factors a person can actually set; anything else is treated as unmeasured.
fn valid(zoom: f64) -> Option<f64> {
    (zoom.is_finite() && (0.1..=10.0).contains(&zoom)).then_some(zoom)
}

/// Convert a CSS-pixel hole to logical points. Rounds to whole points like the UI did.
pub(crate) fn scale_rect(rect: Rect, zoom: f64) -> Rect {
    let zoom = valid(zoom).unwrap_or(1.0);
    let scale = |value: f64| (value * zoom).round();
    Rect {
        x: scale(rect.x),
        y: scale(rect.y),
        width: scale(rect.width),
        height: scale(rect.height),
    }
}

/// Convert `rect` using the live page zoom of the window that sent it.
pub(crate) fn to_logical(app: &AppHandle, window: &Window, rect: Rect) -> Rect {
    scale_rect(rect, parent_zoom(app, window).unwrap_or(1.0))
}

/// `pageZoom` of the caller window's own webview, or `None` when it cannot be read right now.
///
/// Commands run on the main thread, where `with_webview` runs its closure in place, so the answer
/// is there when the call returns. Nothing waits: if it is not (another thread, no native view),
/// the caller falls back to no zoom rather than blocking the OS callback.
#[cfg(target_os = "macos")]
fn parent_zoom(app: &AppHandle, window: &Window) -> Option<f64> {
    use std::sync::mpsc::sync_channel;

    use objc2::msg_send;

    use super::native_view::with_native_view;

    let parent = tauri::Manager::get_webview(app, window.label())?;
    let (tx, rx) = sync_channel::<f64>(1);
    with_native_view(&parent, move |view| {
        // SAFETY: `view` is a live WKWebView on the main thread; `pageZoom` returns a CGFloat.
        let zoom: f64 = unsafe { msg_send![view, pageZoom] };
        let _ = tx.try_send(zoom);
    })
    .ok()?;
    rx.try_recv().ok().and_then(valid)
}

#[cfg(not(target_os = "macos"))]
fn parent_zoom(_app: &AppHandle, _window: &Window) -> Option<f64> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rect() -> Rect {
        Rect {
            x: 76.5,
            y: 131.0,
            width: 608.0,
            height: 385.0,
        }
    }

    #[test]
    fn zoom_one_only_rounds() {
        let r = scale_rect(rect(), 1.0);
        assert_eq!((r.x, r.y, r.width, r.height), (77.0, 131.0, 608.0, 385.0));
    }

    #[test]
    fn zoom_two_scales_every_edge() {
        let r = scale_rect(rect(), 2.0);
        assert_eq!((r.x, r.y, r.width, r.height), (153.0, 262.0, 1216.0, 770.0));
    }

    #[test]
    fn invalid_zoom_is_ignored() {
        for zoom in [0.0, -2.0, f64::NAN, f64::INFINITY, 99.0] {
            let r = scale_rect(rect(), zoom);
            assert_eq!((r.x, r.width), (77.0, 608.0), "zoom {zoom}");
        }
    }
}
