//! Regression: switching the pill window to a panel class must not break a web view's key-value
//! observation of that window, or destroying the window (idle eviction) aborts the whole app with
//! "Cannot remove an observer ... because it is not registered as an observer".
//!
//! Runs without the libtest harness because AppKit windows and `WKWebView` need the process main
//! thread. The default run exercises the shipped `swap_class` and must exit cleanly. It then
//! re-runs itself with the old in-place class change and requires that child to die, so the test
//! proves it can fail rather than passing vacuously.

#[cfg(target_os = "macos")]
#[allow(dead_code)]
#[path = "../src/companion/panel.rs"]
mod panel;

#[cfg(target_os = "macos")]
mod scenario {
    use objc2::ffi::object_setClass;
    use objc2::rc::Retained;
    use objc2::runtime::AnyObject;
    use objc2::{msg_send, MainThreadMarker};
    use objc2_app_kit::{NSApplication, NSBackingStoreType, NSView, NSWindow, NSWindowStyleMask};
    use objc2_foundation::{NSPoint, NSRect, NSSize};
    use objc2_web_kit::{WKWebView, WKWebViewConfiguration};

    use super::panel::mac;

    /// A window holding a web view, like tao + wry build for the companion, then converted to the
    /// panel class and torn down the way `evict` does. `naive` is the behavior before the fix.
    pub fn run(naive: bool) {
        let mtm = MainThreadMarker::new().expect("the test runs on the main thread");
        let _app = NSApplication::sharedApplication(mtm);
        let frame = NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(200.0, 200.0));
        let window = unsafe {
            NSWindow::initWithContentRect_styleMask_backing_defer(
                mtm.alloc(),
                frame,
                NSWindowStyleMask::Borderless,
                NSBackingStoreType::Buffered,
                false,
            )
        };
        unsafe { window.setReleasedWhenClosed(false) };
        let holder = NSView::initWithFrame(mtm.alloc(), frame);
        window.setContentView(Some(&holder));
        let wrapper = NSView::initWithFrame(mtm.alloc(), frame);
        holder.addSubview(&wrapper);
        let config = unsafe { WKWebViewConfiguration::new(mtm) };
        let web = unsafe { WKWebView::initWithFrame_configuration(mtm.alloc(), frame, &config) };
        wrapper.addSubview(&web);
        let second = NSView::initWithFrame(
            mtm.alloc(),
            NSRect::new(NSPoint::new(5.0, 6.0), NSSize::new(7.0, 8.0)),
        );
        holder.addSubview(&second);

        let class = mac::panel_class().expect("NSPanel layout matches NSWindow");
        let object = Retained::as_ptr(&window) as *mut AnyObject;
        if !naive {
            assert!(window.makeFirstResponder(None));
            // Unfocused windows report the NSWindow itself as firstResponder; swap_class must
            // tolerate non-NSView responders before testing nested view focus preservation.
            unsafe { mac::swap_class(object, class) };
        }
        assert!(
            window.makeFirstResponder(Some(&web)),
            "the nested web view can take focus"
        );

        // SAFETY: a live window, on the main thread.
        unsafe {
            if naive {
                object_setClass(object, class);
            } else {
                mac::swap_class(object, class);
            }
        }
        let owner: Option<Retained<AnyObject>> = unsafe { msg_send![&*web, window] };
        assert!(naive || owner.is_some(), "the web view rejoins the window");
        if !naive {
            let views = holder.subviews();
            assert_eq!(views.len(), 2, "no content view is lost");
            assert!(
                Retained::as_ptr(&views.objectAtIndex(0)) as *const AnyObject
                    == Retained::as_ptr(&wrapper) as *const AnyObject,
                "order is kept"
            );
            assert_eq!(second.frame().origin.x, 5.0, "frames are kept");
            let focus = window.firstResponder().expect("a first responder");
            assert!(
                Retained::as_ptr(&focus) as *const AnyObject
                    == Retained::as_ptr(&web) as *const AnyObject,
                "keyboard focus returns to the nested web view"
            );
        }
        // Destroying a window detaches its web view, which removes the observation.
        web.removeFromSuperview();
        wrapper.removeFromSuperview();
        window.close();
    }
}

fn main() {
    #[cfg(target_os = "macos")]
    {
        if std::env::args().nth(1).as_deref() == Some("naive") {
            scenario::run(true);
            return;
        }
        scenario::run(false);
        let exe = std::env::current_exe().expect("test binary path");
        let status = std::process::Command::new(exe)
            .arg("naive")
            .stderr(std::process::Stdio::null())
            .status()
            .expect("spawn the pre-fix scenario");
        assert!(
            !status.success(),
            "the pre-fix class change must still break observation, or this test proves nothing"
        );
    }
    println!("companion_panel_kvo: ok");
}
