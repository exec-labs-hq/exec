//! Native screen tool selector in the nonactivating ink panel.

use objc2::rc::Retained;
use objc2::runtime::Bool;
use objc2::{define_class, msg_send, sel, DefinedClass, MainThreadMarker, MainThreadOnly};
use objc2_app_kit::{NSEvent, NSSegmentDistribution, NSSegmentStyle, NSSegmentedControl};
use objc2_foundation::{NSPoint, NSRect, NSSize, NSString};

use super::ScreenTool;

const WIDTH: f64 = 200.0;
const HEIGHT: f64 = 28.0;
const TOP_INSET: f64 = 56.0;
const MENU_BAR_GAP: f64 = 12.0;

pub(super) fn top_inset(display_height: f64, menu_bar_inset: f64) -> f64 {
    let inset = if menu_bar_inset.is_finite() {
        (menu_bar_inset.max(0.0) + MENU_BAR_GAP).max(TOP_INSET)
    } else {
        TOP_INSET
    };
    if display_height.is_finite() && display_height > HEIGHT {
        inset.min(display_height - HEIGHT)
    } else {
        inset
    }
}

define_class!(
    #[unsafe(super(NSSegmentedControl))]
    #[thread_kind = MainThreadOnly]
    #[name = "ExecInkToolPicker"]
    #[ivars = Box<dyn Fn(ScreenTool)>]
    pub(super) struct ToolPicker;

    impl ToolPicker {
        // Select a tool on the first click while the underlying app keeps focus.
        #[unsafe(method(acceptsFirstMouse:))]
        fn accepts_first_mouse(&self, _event: Option<&NSEvent>) -> Bool {
            Bool::YES
        }

        #[unsafe(method(chooseScreenTool:))]
        fn choose_screen_tool(&self, _sender: &NSSegmentedControl) {
            let tool = match self.selectedSegment() {
                0 => ScreenTool::Pencil,
                1 => ScreenTool::Area,
                _ => return,
            };
            (self.ivars())(tool);
        }
    }
);

impl ToolPicker {
    pub(super) fn new(mtm: MainThreadMarker, on_choice: Box<dyn Fn(ScreenTool)>) -> Retained<Self> {
        let this = Self::alloc(mtm).set_ivars(on_choice);
        let frame = NSRect::new(NSPoint::ZERO, NSSize::new(WIDTH, HEIGHT));
        // SAFETY: AppKit initializes the fresh control; the weak target is this live control
        // and the selector is implemented above with the standard one-sender action signature.
        let this: Retained<Self> = unsafe {
            let this: Retained<Self> = msg_send![super(this), initWithFrame: frame];
            this.setTarget(Some(&this));
            this.setAction(Some(sel!(chooseScreenTool:)));
            this
        };
        this.setSegmentStyle(NSSegmentStyle::Rounded);
        this.setSegmentCount(2);
        this.setSegmentDistribution(NSSegmentDistribution::FillEqually);
        this.setLabel_forSegment(&NSString::from_str("Magic Pencil"), 0);
        this.setLabel_forSegment(&NSString::from_str("Select Area"), 1);
        this.setRefusesFirstResponder(true);
        this
    }

    pub(super) fn place(&self, display_width: f64, display_height: f64, menu_bar_inset: f64) {
        self.setFrameOrigin(NSPoint::new(
            ((display_width - WIDTH) / 2.0).max(0.0),
            top_inset(display_height, menu_bar_inset),
        ));
    }

    pub(super) fn select_tool(&self, tool: ScreenTool) {
        self.setSelectedSegment(match tool {
            ScreenTool::Pencil => 0,
            ScreenTool::Area => 1,
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn top_inset_clears_standard_menu_bar_notched_menu_bar_and_fullscreen_notched_space() {
        // Standard 24pt menu bar -> safe 56pt floor
        assert_eq!(top_inset(1080.0, 24.0), 56.0);
        // 44pt notched MacBook Pro menu bar -> 44 + 12 = 56pt
        assert_eq!(top_inset(1117.0, 44.0), 56.0);
        // 0pt fullscreen notched space (visibleFrame == frame) -> safe 56pt floor clears 44pt camera housing
        assert_eq!(top_inset(1117.0, 0.0), 56.0);
        // Taller scaled menu bar -> menu_bar_inset + 12pt
        assert_eq!(top_inset(1117.0, 50.0), 62.0);
    }
}
