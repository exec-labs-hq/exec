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

#[cfg(target_os = "macos")]
mod mac {
    use objc2::ffi::object_setClass;
    use objc2::runtime::{AnyClass, AnyObject, Bool, ClassBuilder, Sel};
    use objc2::{msg_send, sel};
    use objc2_foundation::NSRect;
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
    fn panel_class() -> Option<&'static AnyClass> {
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
            object_setClass(object, class);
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
pub fn make_non_activating(app: &tauri::AppHandle, window: &tauri::WebviewWindow) {
    #[cfg(target_os = "macos")]
    {
        let Ok(pointer) = window.ns_window() else {
            return;
        };
        // A raw pointer is not Send; carry it as an address and rebuild it on the main thread.
        let address = pointer as usize;
        let apply = move || {
            // SAFETY: the window outlives this call (the shell keeps it for the app's lifetime) and
            // this runs on the main thread.
            if !unsafe { mac::apply(address as *mut std::ffi::c_void) } {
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
