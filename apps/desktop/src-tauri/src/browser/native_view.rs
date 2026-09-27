//! Borrow a tab's `WKWebView` without keeping it alive.
//!
//! On macOS, Tauri's `with_webview` hands the closure three owned references
//! (`Retained::into_raw`): the `WKWebView`, its `WKUserContentController`, and
//! its `NSWindow`. Nothing releases them, so each call pins a page and its
//! WebContent process for the life of the app, even after the tab closes.
//! Every native page access goes through here, which takes those references
//! back so they are released when the closure returns.

use std::ffi::c_void;

use objc2::rc::Retained;
use objc2::runtime::AnyObject;
use objc2_web_kit::WKWebView;

/// Run `f` on the main thread with `webview`'s live `WKWebView`.
pub(crate) fn with_native_view<F>(webview: &tauri::Webview, f: F) -> tauri::Result<()>
where
    F: FnOnce(&WKWebView) + Send + 'static,
{
    webview.with_webview(move |platform| {
        // SAFETY: tauri-runtime-wry creates each pointer with `Retained::into_raw`
        // for this one closure call, so this closure owns exactly one reference
        // to each, and adopting it here is the only release.
        let (view, _controller, _window) = unsafe {
            (
                adopt(platform.inner()),
                adopt(platform.controller()),
                adopt(platform.ns_window()),
            )
        };
        if let Some(view) = view {
            // SAFETY: the pointer is wry's `WryWebView`, a `WKWebView` subclass.
            f(unsafe { &*Retained::as_ptr(&view).cast::<WKWebView>() });
        }
    })
}

/// Take ownership of one reference produced by `Retained::into_raw`.
///
/// # Safety
/// `pointer` is null or an owned reference that nothing else will release.
unsafe fn adopt(pointer: *mut c_void) -> Option<Retained<AnyObject>> {
    unsafe { Retained::from_raw(pointer.cast::<AnyObject>()) }
}

#[cfg(test)]
mod tests {
    use objc2::msg_send;
    use objc2::rc::Retained;
    use objc2::runtime::NSObject;

    use super::adopt;

    fn retain_count(object: &NSObject) -> usize {
        unsafe { msg_send![object, retainCount] }
    }

    #[test]
    fn adopting_a_handed_out_reference_releases_it_exactly_once() {
        let object = NSObject::new();
        let baseline = retain_count(&object);
        // What Tauri does for each `with_webview` call.
        let handed_out = Retained::into_raw(object.clone()).cast::<std::ffi::c_void>();
        assert_eq!(retain_count(&object), baseline + 1);

        drop(unsafe { adopt(handed_out) });

        assert_eq!(retain_count(&object), baseline);
        assert!(unsafe { adopt(std::ptr::null_mut()) }.is_none());
    }
}
