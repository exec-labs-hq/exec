//! The windows on screen right now, with the app each belongs to, for the privacy check.

use core_foundation::base::{CFType, TCFType};
use core_foundation::dictionary::CFDictionary;
use core_foundation::number::CFNumber;
use core_foundation::string::CFString;
use core_graphics::window::{
    copy_window_info, kCGNullWindowID, kCGWindowListExcludeDesktopElements,
    kCGWindowListOptionOnScreenOnly, kCGWindowName, kCGWindowOwnerPID,
};
use objc2_app_kit::NSRunningApplication;

use super::guard::WindowId;

fn bundle_of(pid: i32) -> String {
    NSRunningApplication::runningApplicationWithProcessIdentifier(pid)
        .and_then(|app| app.bundleIdentifier())
        .map(|b| b.to_string())
        .unwrap_or_default()
}

/// Every window that is on screen. Titles are only as readable as macOS lets them be; a missing
/// title is an empty one, and the owning app is still checked.
pub fn visible() -> Vec<WindowId> {
    let Some(list) = copy_window_info(
        kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements,
        kCGNullWindowID,
    ) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for item in list.iter() {
        // SAFETY: each entry of the window list is a dictionary; the get rule takes our own count.
        let dict: CFDictionary<CFString, CFType> =
            unsafe { CFDictionary::wrap_under_get_rule(*item as _) };
        // SAFETY: both keys are static CFStrings owned by CoreGraphics.
        let (pid_key, name_key) = unsafe {
            (
                CFString::wrap_under_get_rule(kCGWindowOwnerPID),
                CFString::wrap_under_get_rule(kCGWindowName),
            )
        };
        let Some(pid) = dict
            .find(&pid_key)
            .and_then(|v| v.downcast::<CFNumber>())
            .and_then(|n| n.to_i32())
        else {
            continue;
        };
        let title = dict
            .find(&name_key)
            .and_then(|v| v.downcast::<CFString>())
            .map(|s| s.to_string())
            .unwrap_or_default();
        out.push(WindowId {
            pid,
            bundle_id: bundle_of(pid),
            title,
        });
    }
    out
}
