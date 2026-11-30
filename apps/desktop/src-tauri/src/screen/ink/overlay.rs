//! The transparent layer over one display that people draw on. Created once, on first use, and
//! only shown while the voice key is held. It never becomes the key window or the active app, so
//! the app underneath keeps the keyboard and stays in front.

use std::cell::RefCell;
use std::rc::Rc;

use objc2::rc::Retained;
use objc2::runtime::Bool;
use objc2::{define_class, msg_send, MainThreadMarker, MainThreadOnly};
use objc2_app_kit::{
    NSBackingStoreType, NSColor, NSPanel, NSScreen, NSWindowCollectionBehavior, NSWindowStyleMask,
};
use objc2_foundation::{NSPoint, NSRect, NSSize};

use super::flow::{decide_show, ShowDecision};
use super::machine::Event;
use super::stroke::Stroke;
use super::tool_picker::ToolPicker;
use super::view::InkView;
use super::ScreenTool;
use crate::screen::display_rect::DisplayRect;
use crate::BridgeSlot;
use std::sync::Arc;
use tauri::{AppHandle, Manager};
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
    picker: Retained<ToolPicker>,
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

fn build(mtm: MainThreadMarker, frame: NSRect, on_event: Box<dyn Fn(Event)>) -> Overlay {
    let on_event: Rc<dyn Fn(Event)> = on_event.into();
    let on_pen = on_event.clone();
    let view = InkView::new(
        mtm,
        NSRect::new(NSPoint::ZERO, frame.size),
        Box::new(move |pen| on_pen(Event::Pen(pen))),
    );
    let picker = ToolPicker::new(mtm, Box::new(move |tool| on_event(Event::ChooseTool(tool))));
    view.addSubview(&picker);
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
    Overlay {
        panel,
        view,
        picker,
    }
}

fn menu_bar_inset_for(mtm: MainThreadMarker, frame: NSRect) -> f64 {
    let cx = frame.origin.x + frame.size.width * 0.5;
    let cy = frame.origin.y + frame.size.height * 0.5;
    for screen in NSScreen::screens(mtm).iter() {
        let sf = screen.frame();
        if cx >= sf.origin.x
            && cx < sf.origin.x + sf.size.width
            && cy >= sf.origin.y
            && cy < sf.origin.y + sf.size.height
        {
            let vf = screen.visibleFrame();
            return (sf.size.height - vf.size.height - (vf.origin.y - sf.origin.y)).max(0.0);
        }
    }
    0.0
}
/// Put the layer over `rect` and show it. The event handler is only created on the first use.
/// Returns the layer's window number, so a capture can leave out just this window.
pub(super) fn show(
    mtm: MainThreadMarker,
    rect: DisplayRect,
    tool: ScreenTool,
    on_event: impl FnOnce() -> Box<dyn Fn(Event)>,
) -> u32 {
    let frame = frame_of(rect);
    OVERLAY.with(|slot| {
        let mut slot = slot.borrow_mut();
        let overlay = slot.get_or_insert_with(|| build(mtm, frame, on_event()));
        overlay.view.set_mark(Vec::new(), None);
        overlay.panel.setFrame_display(frame, true);
        overlay.picker.place(
            frame.size.width,
            frame.size.height,
            menu_bar_inset_for(mtm, frame),
        );
        overlay.picker.select_tool(tool);
        overlay.panel.orderFrontRegardless();
        u32::try_from(overlay.panel.windowNumber()).unwrap_or(0)
    })
}

/// Take the layer off the screen. The mouse reaches the apps underneath again.
pub(super) fn hide() {
    OVERLAY.with(|slot| {
        if let Some(overlay) = slot.borrow().as_ref() {
            overlay.view.set_mark(Vec::new(), None);
            overlay.panel.orderOut(None);
        }
    });
}

/// Show `strokes` on the layer.
pub(super) fn paint(tool: ScreenTool, strokes: Vec<Stroke>, area: Option<DisplayRect>) {
    OVERLAY.with(|slot| {
        if let Some(overlay) = slot.borrow().as_ref() {
            overlay.picker.select_tool(tool);
            overlay.view.set_mark(strokes, area);
        }
    });
}

pub(super) fn admit_show(app: Option<&AppHandle>) -> bool {
    let (spoken_replies, snoozed, handsfree_active) = app
        .and_then(|app| app.try_state::<Arc<BridgeSlot>>())
        .and_then(|slot| slot.get("ink"))
        .map_or((false, false, false), |b| {
            (
                b.spoken_replies(),
                b.voice_is_snoozed(),
                b.handsfree_active(),
            )
        });
    let decision = decide_show(
        spoken_replies,
        snoozed,
        handsfree_active,
        core_graphics::access::ScreenCaptureAccess.preflight(),
    );
    if decision == ShowDecision::Show {
        return true;
    }
    let _ = on_show_declined(app, decision);
    false
}

pub(super) fn on_show_declined(
    app: Option<&AppHandle>,
    decision: ShowDecision,
) -> Option<crate::ipc::ErrorEvent> {
    match decision {
        ShowDecision::DeclineHandsFreeNoPermission => {
            tracing::warn!(target: "ink", reason = "screen_permission", "screen tool declined");
            crate::voice_cues::play(crate::voice_cues::VoiceCue::Error);
            let event = crate::ipc::ErrorEvent {
                kind: "screen_context_failed".into(),
                message:
                    "Screen Recording access is not granted. Open Permissions to share your screen."
                        .into(),
                fix_deeplink: Some("perms".into()),
                transient: false,
            };
            if let Some(app) = app {
                crate::ipc::emit_all(app, crate::ipc::EV_ERROR, event.clone());
            }
            Some(event)
        }
        ShowDecision::DeclinePttNoPermission => {
            tracing::debug!(target: "ink", reason = "screen_permission_ptt", "screen tool declined");
            None
        }
        ShowDecision::DeclineQuietly | ShowDecision::Show => None,
    }
}
