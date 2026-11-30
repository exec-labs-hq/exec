//! Where the picture was taken: the app in front, its window, and which display. Cheap system
//! calls only: no reading of the screen, no accessibility tree.

use objc2_app_kit::NSWorkspace;

use super::drawing::{clean, display_label, MAX_NAME_CHARS};
use crate::screen::display::{self, Target};
use crate::screen::windows;

pub struct Context {
    pub app: String,
    pub window: String,
    pub display: String,
}

pub fn describe(target: &Target) -> Context {
    let front = NSWorkspace::sharedWorkspace().frontmostApplication();
    let pid = front.as_ref().map_or(0, |app| app.processIdentifier());
    let app = front
        .and_then(|app| app.localizedName())
        .map(|name| name.to_string())
        .unwrap_or_default();
    // Windows come front to back, so the first titled one of that app is the one in use.
    let window = windows::visible()
        .into_iter()
        .find(|w| w.pid == pid && !w.title.trim().is_empty())
        .map(|w| w.title)
        .unwrap_or_default();
    Context {
        app: clean(&app, MAX_NAME_CHARS),
        window: clean(&window, MAX_NAME_CHARS),
        display: describe_display(target),
    }
}

pub(super) fn describe_display(target: &Target) -> String {
    let displays = display::all();
    let index = displays
        .iter()
        .position(|d| d.id == target.id)
        .map_or(1, |i| i + 1);
    display_label(index, displays.len().max(1))
}
