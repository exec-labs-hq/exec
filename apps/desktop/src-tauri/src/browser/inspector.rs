//! Keep a browser tab's WebKit inspector in its own window.
//!
//! WebKit docks the inspector into the inspected view's *superview*. For a
//! browser tab that superview is the whole Exec window, so a docked inspector
//! covers the Exec UI. Worse, when a docked inspector undocks or closes, WebKit
//! resets the inspected view's frame to `(0, 0, superview width, ...)`: the tab
//! then spans the full Exec window, and nothing in React notices because the
//! placeholder hole it tracks never changed size.
//!
//! WebKit only docks when its attachment view is visible and large enough
//! (`WebInspectorUIProxy::platformCanAttach`). Pointing the attachment view at
//! a hidden, zero-size subview makes docking permanently unavailable: the
//! inspector always opens detached, its dock buttons stay disabled, and any
//! frame bookkeeping WebKit does lands on the placeholder instead of the tab.

/// Pin the inspector of `webview` to a detached window. Idempotent and
/// best-effort: on a WebKit without these private selectors it does nothing,
/// and it never panics across the main-thread callback.
#[cfg(target_os = "macos")]
pub(crate) fn keep_detached(webview: &tauri::Webview) {
    use objc2::rc::Retained;
    use objc2::runtime::AnyObject;
    use objc2::{class, msg_send, sel};

    let _ = webview.with_webview(|platform_webview| unsafe {
        let view = platform_webview.inner() as *mut AnyObject;
        if view.is_null() {
            return;
        }
        let view = &*view;
        let can_get: bool = msg_send![view, respondsToSelector: sel!(_inspectorAttachmentView)];
        let can_set: bool = msg_send![view, respondsToSelector: sel!(_setInspectorAttachmentView:)];
        if !can_get || !can_set {
            return;
        }
        // WebKit reports the web view itself until an attachment view is set.
        let current: *mut AnyObject = msg_send![view, _inspectorAttachmentView];
        if !current.is_null() && !std::ptr::eq(current, view) {
            return;
        }
        // WebKit holds the attachment view weakly, so the web view owns it as a
        // hidden subview: it lives exactly as long as the tab and moves with it.
        let placeholder: Retained<AnyObject> = msg_send![class!(NSView), new];
        let () = msg_send![&*placeholder, setHidden: true];
        let () = msg_send![view, addSubview: &*placeholder];
        let () = msg_send![view, _setInspectorAttachmentView: &*placeholder];
    });
}

#[cfg(not(target_os = "macos"))]
pub(crate) fn keep_detached(_webview: &tauri::Webview) {}
