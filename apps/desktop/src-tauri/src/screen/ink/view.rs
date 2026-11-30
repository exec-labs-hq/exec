//! The surface people draw on: one view that turns the mouse into pen events and paints the lines.
//!
//! It is flipped, so a point in the view is already a point on the display (top-left origin), the
//! space the lines are kept in.

use std::cell::RefCell;
use std::ffi::c_void;

use objc2::rc::Retained;
use objc2::runtime::Bool;
use objc2::{define_class, msg_send, AnyThread, DefinedClass, MainThreadMarker, MainThreadOnly};
use objc2_app_kit::{
    NSCursor, NSEvent, NSGraphicsContext, NSTrackingArea, NSTrackingAreaOptions, NSView,
};
use objc2_foundation::{NSPoint, NSRect};

use super::machine::Pen;
use super::paint::{paint, Scale};
use super::stroke::{Point, Stroke};
use super::style::HIT_SURFACE_ALPHA;
use crate::screen::display_rect::DisplayRect;

pub(super) struct ViewIvars {
    strokes: RefCell<Vec<Stroke>>,
    area: std::cell::Cell<Option<DisplayRect>>,
    on_pen: Box<dyn Fn(Pen)>,
}

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGContextSetRGBFillColor(context: *mut c_void, r: f64, g: f64, b: f64, a: f64);
    fn CGContextFillRect(context: *mut c_void, rect: NSRect);
    fn CGContextSetRGBStrokeColor(context: *mut c_void, r: f64, g: f64, b: f64, a: f64);
    fn CGContextStrokeRectWithWidth(context: *mut c_void, rect: NSRect, width: f64);
}

define_class!(
    #[unsafe(super(NSView))]
    #[thread_kind = MainThreadOnly]
    #[name = "ExecInkView"]
    #[ivars = ViewIvars]
    pub(super) struct InkView;

    impl InkView {
        #[unsafe(method(isFlipped))]
        fn is_flipped(&self) -> Bool {
            Bool::YES
        }

        /// The first click must draw, not just bring the app forward.
        #[unsafe(method(acceptsFirstMouse:))]
        fn accepts_first_mouse(&self, _event: Option<&NSEvent>) -> Bool {
            Bool::YES
        }

        #[unsafe(method(mouseDown:))]
        fn mouse_down(&self, event: &NSEvent) {
            self.pen(event, Pen::Down);
        }

        #[unsafe(method(mouseDragged:))]
        fn mouse_dragged(&self, event: &NSEvent) {
            self.pen(event, Pen::Move);
        }

        #[unsafe(method(mouseUp:))]
        fn mouse_up(&self, event: &NSEvent) {
            self.pen(event, Pen::Move);
            (self.ivars().on_pen)(Pen::Up);
        }

        #[unsafe(method(cursorUpdate:))]
        fn cursor_update(&self, _event: &NSEvent) {
            NSCursor::crosshairCursor().set();
        }

        #[unsafe(method(drawRect:))]
        fn draw_rect(&self, dirty: NSRect) {
            let Some(graphics) = NSGraphicsContext::currentContext() else {
                return;
            };
            let context = Retained::as_ptr(&graphics.CGContext()).cast_mut().cast::<c_void>();
            // SAFETY: `context` is the live context AppKit is drawing this view with.
            unsafe {
                CGContextSetRGBFillColor(context, 0.0, 0.0, 0.0, HIT_SURFACE_ALPHA);
                CGContextFillRect(context, dirty);
                if let Some(area) = self.ivars().area.get() {
                    let rect = NSRect::new(NSPoint::new(area.x, area.y), objc2_foundation::NSSize::new(area.width, area.height));
                    // A neutral one-point marquee with an edge that stays visible over light or dark content.
                    CGContextSetRGBStrokeColor(context, 0.0, 0.0, 0.0, 0.5);
                    CGContextStrokeRectWithWidth(context, rect, 2.0);
                    CGContextSetRGBStrokeColor(context, 1.0, 1.0, 1.0, 1.0);
                    CGContextStrokeRectWithWidth(context, rect, 1.0);
                } else {
                    paint(context, &self.ivars().strokes.borrow(), Scale { x: 1.0, y: 1.0 }, None);
                }
            }
        }
    }
);

impl InkView {
    pub(super) fn new(
        mtm: MainThreadMarker,
        frame: NSRect,
        on_pen: Box<dyn Fn(Pen)>,
    ) -> Retained<Self> {
        let this = Self::alloc(mtm).set_ivars(ViewIvars {
            strokes: RefCell::new(Vec::new()),
            area: std::cell::Cell::new(None),
            on_pen,
        });
        // SAFETY: the designated initializer of NSView, on a freshly allocated instance.
        let this: Retained<Self> = unsafe { msg_send![super(this), initWithFrame: frame] };
        // The crosshair is set by a tracking area, which works while another app is active.
        let options = NSTrackingAreaOptions::CursorUpdate
            | NSTrackingAreaOptions::ActiveAlways
            | NSTrackingAreaOptions::InVisibleRect;
        // SAFETY: a tracking area owned by this view, on the main thread.
        unsafe {
            let area = NSTrackingArea::initWithRect_options_owner_userInfo(
                NSTrackingArea::alloc(),
                NSRect::ZERO,
                options,
                Some(&this),
                None,
            );
            this.addTrackingArea(&area);
        }
        this
    }

    /// Replace the lines shown and repaint.
    pub(super) fn set_mark(&self, strokes: Vec<Stroke>, area: Option<DisplayRect>) {
        self.ivars().area.set(area);
        *self.ivars().strokes.borrow_mut() = strokes;
        self.setNeedsDisplay(true);
    }

    fn pen(&self, event: &NSEvent, make: fn(Point) -> Pen) {
        let at: NSPoint = self.convertPoint_fromView(event.locationInWindow(), None);
        (self.ivars().on_pen)(make(Point { x: at.x, y: at.y }));
    }
}
