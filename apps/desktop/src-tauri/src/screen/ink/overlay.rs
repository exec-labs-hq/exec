//! The transparent layer over one display that people draw on. Created once, on first use, and
//! only shown while the voice key is held. It never becomes the key window or the active app, so
//! the app underneath keeps the keyboard and stays in front.

use std::cell::RefCell;

use objc2::rc::Retained;
use objc2::runtime::Bool;
use objc2::{define_class, msg_send, MainThreadMarker, MainThreadOnly};
use objc2_app_kit::{
    NSBackingStoreType, NSColor, NSPanel, NSScreen, NSWindowCollectionBehavior, NSWindowStyleMask,
};
use objc2_foundation::{NSPoint, NSRect, NSSize};

use super::machine::Pen;
use super::stroke::Stroke;
use super::view::InkView;
use crate::screen::display_rect::DisplayRect;

/// `NSPopUpMenuWindowLevel`: above the menu bar, the Dock and full-screen apps.
const LEVEL: isize = 101;

define_class!(
    #[unsafe(super(NSPanel))]
    #[thread_kind = MainThreadOnly]
    #[name = "ExecInkPanel"]
    struct InkPanel;

    impl InkPanel {
        #[unsafe(method(canBecomeKeyWindow))]
        fn can_become_key(&self) -> Bool {
            Bool::NO
        }

        #[unsafe(method(canBecomeMainWindow))]
        fn can_become_main(&self) -> Bool {
            Bool::NO
        }

        /// The layer covers the menu bar too, so macOS must not move it down out of the way.
        #[unsafe(method(constrainFrameRect:toScreen:))]
        fn constrain(&self, frame: NSRect, _screen: Option<&NSScreen>) -> NSRect {
            frame
        }
    }
);

struct Overlay {
    panel: Retained<InkPanel>,
    view: Retained<InkView>,
}

thread_local! {
    static OVERLAY: RefCell<Option<Overlay>> = const { RefCell::new(None) };
}

/// A display's rectangle (points, top-left origin from the main display) as an AppKit frame
/// (bottom-left origin from the main display).
pub(super) fn frame_of(rect: DisplayRect) -> NSRect {
    let main = core_graphics::display::CGDisplay::main()
        .bounds()
        .size
        .height;
    NSRect::new(
        NSPoint::new(rect.x, main - rect.y - rect.height),
        NSSize::new(rect.width, rect.height),
    )
}

fn build(mtm: MainThreadMarker, frame: NSRect, on_pen: Box<dyn Fn(Pen)>) -> Overlay {
    let view = InkView::new(mtm, NSRect::new(NSPoint::ZERO, frame.size), on_pen);
    let this = InkPanel::alloc(mtm).set_ivars(());
    let style = NSWindowStyleMask::Borderless | NSWindowStyleMask::NonactivatingPanel;
    // SAFETY: the designated initializer of NSPanel, on a freshly allocated instance.
    let panel: Retained<InkPanel> = unsafe {
        msg_send![super(this), initWithContentRect: frame, styleMask: style,
            backing: NSBackingStoreType::Buffered, defer: false]
    };
    panel.setOpaque(false);
    panel.setBackgroundColor(Some(&NSColor::clearColor()));
    panel.setHasShadow(false);
    panel.setLevel(LEVEL);
    // SAFETY: the panel is owned here and never closed, only hidden.
    unsafe { panel.setReleasedWhenClosed(false) };
    panel.setHidesOnDeactivate(false);
    panel.setFloatingPanel(true);
    panel.setCollectionBehavior(
        NSWindowCollectionBehavior::CanJoinAllSpaces
            | NSWindowCollectionBehavior::Stationary
            | NSWindowCollectionBehavior::FullScreenAuxiliary
            | NSWindowCollectionBehavior::IgnoresCycle,
    );
    panel.setContentView(Some(&view));
    Overlay { panel, view }
}

/// Put the layer over `rect` and show it. `on_pen` is only used the first time, to build the view.
/// Returns the layer's window number, so a capture can leave out just this window.
pub(super) fn show(
    mtm: MainThreadMarker,
    rect: DisplayRect,
    on_pen: impl FnOnce() -> Box<dyn Fn(Pen)>,
) -> u32 {
    let frame = frame_of(rect);
    OVERLAY.with(|slot| {
        let mut slot = slot.borrow_mut();
        let overlay = slot.get_or_insert_with(|| build(mtm, frame, on_pen()));
        overlay.view.set_strokes(Vec::new());
        overlay.panel.setFrame_display(frame, true);
        overlay.panel.orderFrontRegardless();
        u32::try_from(overlay.panel.windowNumber()).unwrap_or(0)
    })
}

/// Take the layer off the screen. The mouse reaches the apps underneath again.
pub(super) fn hide() {
    OVERLAY.with(|slot| {
        if let Some(overlay) = slot.borrow().as_ref() {
            overlay.view.set_strokes(Vec::new());
            overlay.panel.orderOut(None);
        }
    });
}

/// Show `strokes` on the layer.
pub(super) fn paint(strokes: Vec<Stroke>) {
    OVERLAY.with(|slot| {
        if let Some(overlay) = slot.borrow().as_ref() {
            overlay.view.set_strokes(strokes);
        }
    });
}
