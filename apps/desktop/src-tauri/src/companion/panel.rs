//! Make the pill a non-activating floating panel on macOS.
//!
//! A plain window that cannot become key swallows the first click of an app that is not active, so
//! the pill's buttons would do nothing while another app is in front. A non-activating panel takes
//! the click without making Exec the active app, which is how a call control has to behave: using
//! it must never pull the person out of what they are typing.
//!
//! tao creates every window as an `NSWindow` subclass. `NSPanel` has the same instance size as
//! `NSWindow` (checked at runtime below), so the window's class can be switched to a small
//! `NSPanel` subclass in place, which is what the community panel plugins do too.
//!
//! The web view observes its window with key-value observing, and changing the class under a live
//! observation makes AppKit raise when the view later detaches ("Cannot remove an observer ...
//! because it is not registered"). Destroying the window, as `evict` does, then aborts the app.
//! So the content views leave the window before the class changes and rejoin after it, which
//! registers their observations against the final class. Keyboard focus is handed back to the same view,
//! and `tests/companion_panel_kvo.rs` proves both.

#[cfg(target_os = "macos")]
pub(crate) mod mac {
    use objc2::ffi::object_setClass;
    use objc2::rc::Retained;
    use objc2::runtime::{AnyClass, AnyObject, Bool, ClassBuilder, Sel};
    use objc2::{msg_send, sel};
    use objc2_foundation::{NSArray, NSRect};
    use std::ffi::c_void;
    use std::sync::OnceLock;

    /// `NSWindowStyleMaskNonactivatingPanel`.
    const NONACTIVATING_PANEL: usize = 1 << 7;
    /// `CanJoinAllSpaces | Stationary | IgnoresCycle | FullScreenAuxiliary`: on every Space, over full-screen apps.
    const ALL_SPACES_OVER_FULL_SCREEN: usize = (1 << 0) | (1 << 4) | (1 << 6) | (1 << 8);

    extern "C" fn never(_this: &AnyObject, _sel: Sel) -> Bool {
        Bool::NO
    }

    /// Corner tabs deliberately touch the desktop edges, including behind the Dock.
    extern "C" fn unconstrained(
        _this: &AnyObject,
        _sel: Sel,
        frame: NSRect,
        _screen: *mut AnyObject,
    ) -> NSRect {
        frame
    }

    pub unsafe fn set_level(window: *mut c_void, tab: bool) {
        if window.is_null() {
            return;
        }
        // AppKit's documented NSStatusWindowLevel and NSFloatingWindowLevel. Read no screen data.
        let level: isize = if tab { 25 } else { 3 };
        // SAFETY: caller provides a live NSWindow and runs on its main thread.
        unsafe {
            let _: () = msg_send![&*window.cast::<AnyObject>(), setLevel: level];
        }
    }

    /// The panel class, made once. `None` if the layout assumption does not hold on this system.
    pub fn panel_class() -> Option<&'static AnyClass> {
        static CLASS: OnceLock<Option<&'static AnyClass>> = OnceLock::new();
        *CLASS.get_or_init(|| {
            let panel = AnyClass::get(c"NSPanel")?;
            let window = AnyClass::get(c"NSWindow")?;
            if panel.instance_size() != window.instance_size() {
                return None;
            }
            let mut builder = ClassBuilder::new(c"ExecCompanionPanel", panel)?;
            // SAFETY: both selectors take no arguments and return BOOL, as `never` does.
            unsafe {
                builder.add_method(
                    sel!(canBecomeKeyWindow),
                    never as extern "C" fn(_, _) -> Bool,
                );
                builder.add_method(
                    sel!(canBecomeMainWindow),
                    never as extern "C" fn(_, _) -> Bool,
                );
                builder.add_method(
                    sel!(constrainFrameRect:toScreen:),
                    unconstrained as extern "C" fn(_, _, _, _) -> NSRect,
                );
            }
            Some(builder.register())
        })
    }

    /// Change the window's class without leaving any view observing it under the old class.
    ///
    /// # Safety
    /// `object` is a live `NSWindow` and this runs on the main thread.
    pub unsafe fn swap_class(object: *mut AnyObject, class: &AnyClass) {
        // SAFETY: the caller guarantees a live window on the main thread. Views are retained in
        // `held` while detached and re-added in their original order.
        unsafe {
            let content: Option<Retained<AnyObject>> = msg_send![&*object, contentView];
            let held: Vec<Retained<AnyObject>> = match &content {
                Some(content) => {
                    let views: Retained<NSArray<AnyObject>> = msg_send![&**content, subviews];
                    views.to_vec()
                }
                None => Vec::new(),
            };
            // Detaching a first responder hands focus back to the window; remember who had it,
            // including nested WKWebView subviews inside a detached container view.
            let focus: Option<Retained<AnyObject>> = msg_send![&*object, firstResponder];
            let focus = focus.filter(|responder| {
                let can_check: Bool =
                    msg_send![&**responder, respondsToSelector: sel!(isDescendantOf:)];
                can_check.as_bool()
                    && held.iter().any(|view| {
                        let is_descendant: Bool = msg_send![&**responder, isDescendantOf: &**view];
                        is_descendant.as_bool()
                    })
            });
            for view in &held {
                let _: () = msg_send![&**view, removeFromSuperview];
            }
            object_setClass(object, class);
            if let Some(content) = &content {
                for view in &held {
                    let _: () = msg_send![&**content, addSubview: &**view];
                }
            }
            if let Some(focus) = &focus {
                let _: Bool = msg_send![&*object, makeFirstResponder: &**focus];
            }
        }
    }

    /// Switch `window` into the panel. Main thread only. Returns false if it was left as it was.
    ///
    /// # Safety
    /// `window` is a live `NSWindow` created by tao, and this runs on the main thread.
    pub unsafe fn apply(window: *mut c_void) -> bool {
        let Some(class) = panel_class() else {
            return false;
        };
        if window.is_null() {
            return false;
        }
        let object = window.cast::<AnyObject>();
        // SAFETY: the caller guarantees a live window; the new class has no more instance state
        // than the old one (see the module comment), and all the messages below exist on NSPanel.
        unsafe {
            swap_class(object, class);
            let mask: usize = msg_send![&*object, styleMask];
            let _: () = msg_send![&*object, setStyleMask: mask | NONACTIVATING_PANEL];
            let _: () = msg_send![&*object, setFloatingPanel: Bool::YES];
            // A panel hides when its app is not active by default, which is exactly when we show it.
            let _: () = msg_send![&*object, setHidesOnDeactivate: Bool::NO];
            let _: () = msg_send![&*object, setBecomesKeyOnlyIfNeeded: Bool::YES];
            let _: () = msg_send![&*object, setCollectionBehavior: ALL_SPACES_OVER_FULL_SCREEN];
            let _: () = msg_send![&*object, setExcludedFromWindowsMenu: Bool::YES];
        }
        true
    }
}

/// Main thread only, alongside the frame transaction. Active call controls use normal float level.
pub(super) fn set_corner_tab_level(window: &tauri::WebviewWindow, tab: bool) {
    #[cfg(target_os = "macos")]
    if let Ok(pointer) = window.ns_window() {
        if objc2::MainThreadMarker::new().is_some() {
            // SAFETY: the window is live and this is the main thread.
            unsafe {
                mac::set_level(pointer, tab);
            }
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (window, tab);
    }
}

/// Turn the window into a non-activating panel where the platform has one. Safe to call from any
/// thread: the work is handed to the main thread and its result is only logged.
///
/// Never call `window.set_focusable(...)` on `"companion"` after `swap_class`: `ExecCompanionPanel`
/// subclasses `NSPanel` rather than tao's `TaoWindow`, so `TaoWindow`-specific selectors and ivars
/// do not exist on the swapped class and focusability is already governed by `canBecomeKeyWindow`.
pub fn make_non_activating(app: &tauri::AppHandle, window: &tauri::WebviewWindow) {
    #[cfg(target_os = "macos")]
    {
        let window = window.clone();
        let apply = move || {
            // Resolve `ns_window()` on the main thread right before use so an idle eviction that
            // destroyed `"companion"` before this closure ran safely no-ops instead of UAF.
            let Ok(pointer) = window.ns_window() else {
                return;
            };
            if pointer.is_null() {
                return;
            }
            // SAFETY: `window.ns_window()` succeeded on the main thread, so `pointer` is live for
            // this main-thread turn.
            if !unsafe { mac::apply(pointer) } {
                eprintln!(
                    "[companion] panel behavior unavailable; the pill may need a first click"
                );
            }
        };
        if objc2::MainThreadMarker::new().is_some() {
            apply();
        } else {
            let _ = app.run_on_main_thread(apply);
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, window);
    }
}
