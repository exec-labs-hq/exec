//! Launch a target application and move its front window onto a display.
//!
//! Exec owns these privileged steps so agents never launch processes or build
//! AppleScript themselves. Every name passes `is_safe_app_name` before it
//! reaches a command line, and every command and retry loop is time-bounded.

use std::process::Command;
use std::thread;
use std::time::{Duration, Instant};
use std::{num::NonZeroI32, num::NonZeroU32};

use exec_domain::common::bounded_command::run_bounded;

use super::display::DisplayGeometry;
use super::is_safe_app_name;

const COMMAND_TIMEOUT: Duration = Duration::from_secs(5);
const PLACEMENT_DEADLINE: Duration = Duration::from_secs(5);
const PLACEMENT_INTERVAL: Duration = Duration::from_millis(200);
const MAX_OUTPUT_BYTES: usize = 4_096;
const WINDOW_INSET: f64 = 50.0;
const PLACED: &str = "placed";

/// A running process identified by its PID and LaunchServices launch time.
///
/// A PID alone can be recycled after a process exits. C0-targeted input must
/// therefore revalidate this pair before it posts an event.
#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub(crate) struct TargetProcess {
    pid: NonZeroI32,
    launch_time_micros: u64,
}

impl TargetProcess {
    fn new(pid: i32, launch_time_micros: u64) -> Option<Self> {
        Some(Self {
            pid: NonZeroI32::new(pid)?,
            launch_time_micros: (launch_time_micros > 0).then_some(launch_time_micros)?,
        })
    }

    pub(crate) fn pid(self) -> i32 {
        self.pid.get()
    }
}

/// One visible window owned by a particular running process.
///
/// The opaque fields prevent a caller from supplying a bare PID or WindowServer
/// ID without first resolving and validating the process identity.
#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub(crate) struct TargetWindow {
    process: TargetProcess,
    window_id: NonZeroU32,
}

impl TargetWindow {
    fn new(process: TargetProcess, window_id: u32) -> Option<Self> {
        Some(Self {
            process,
            window_id: NonZeroU32::new(window_id)?,
        })
    }

    pub(crate) fn pid(self) -> i32 {
        self.process.pid()
    }

    pub(crate) fn window_id(self) -> u32 {
        self.window_id.get()
    }
}

#[cfg(target_os = "macos")]
#[allow(dead_code)] // Called only by the opt-in C0 native probe.
mod target {
    use core_foundation::base::{CFType, TCFType, TCFTypeRef};
    use core_foundation::dictionary::{CFDictionary, CFDictionaryRef};
    use core_foundation::number::CFNumber;
    use core_foundation::string::CFString;
    use core_graphics::window::{
        copy_window_info, kCGNullWindowID, kCGWindowListOptionOnScreenOnly, kCGWindowNumber,
        kCGWindowOwnerPID,
    };
    use objc2_app_kit::NSRunningApplication;

    use super::{TargetProcess, TargetWindow};

    /// The launch time has microsecond resolution, which is sufficient to
    /// distinguish an exited process from a later reuse of its PID.
    fn launch_time_micros(pid: i32) -> Option<u64> {
        let application = NSRunningApplication::runningApplicationWithProcessIdentifier(pid);
        let seconds = application?.launchDate()?.timeIntervalSince1970();
        (seconds.is_finite() && seconds > 0.0).then_some((seconds * 1_000_000.0) as u64)
    }

    fn process_for_pid(pid: i32) -> Option<TargetProcess> {
        TargetProcess::new(pid, launch_time_micros(pid)?)
    }

    fn number(
        dictionary: &CFDictionary<CFString, CFType>,
        key: *const std::ffi::c_void,
    ) -> Option<i64> {
        // SAFETY: WindowServer owns immutable, process-lifetime CFString keys.
        // The temporary wrapper retains the key and releases that retain on drop.
        let key = unsafe { CFString::wrap_under_get_rule(key.cast()) };
        dictionary.find(&key)?.downcast::<CFNumber>()?.to_i64()
    }

    fn matching_window_id(dictionary: &CFDictionary<CFString, CFType>, pid: i32) -> Option<u32> {
        (number(dictionary, unsafe { kCGWindowOwnerPID }.cast()) == Some(i64::from(pid)))
            .then(|| number(dictionary, unsafe { kCGWindowNumber }.cast()))
            .flatten()
            .and_then(|id| u32::try_from(id).ok())
            .filter(|id| *id != 0)
    }

    fn on_screen_windows() -> Option<core_foundation::array::CFArray> {
        copy_window_info(kCGWindowListOptionOnScreenOnly, kCGNullWindowID)
    }

    fn on_screen_window_for_pid(pid: i32) -> Option<u32> {
        let windows = on_screen_windows()?;
        windows.get_all_values().into_iter().find_map(|raw| {
            // SAFETY: CGWindowListCopyWindowInfo returns a CFArray containing
            // CFDictionary values. The array retains each dictionary for this scope.
            let dictionary = unsafe {
                CFDictionary::<CFString, CFType>::wrap_under_get_rule(
                    CFDictionaryRef::from_void_ptr(raw),
                )
            };
            matching_window_id(&dictionary, pid)
        })
    }

    fn on_screen_window_is_owned_by(pid: i32, expected_window_id: u32) -> bool {
        let Some(windows) = on_screen_windows() else {
            return false;
        };
        windows.get_all_values().into_iter().any(|raw| {
            // SAFETY: CGWindowListCopyWindowInfo returns a CFArray containing
            // CFDictionary values. The array retains each dictionary for this scope.
            let dictionary = unsafe {
                CFDictionary::<CFString, CFType>::wrap_under_get_rule(
                    CFDictionaryRef::from_void_ptr(raw),
                )
            };
            matching_window_id(&dictionary, pid) == Some(expected_window_id)
        })
    }

    pub(super) fn resolve(pid: i32) -> Option<TargetWindow> {
        let process = process_for_pid(pid)?;
        TargetWindow::new(process, on_screen_window_for_pid(process.pid())?)
    }

    pub(super) fn is_current(target: TargetWindow) -> bool {
        process_for_pid(target.pid()) == Some(target.process)
            && on_screen_window_is_owned_by(target.pid(), target.window_id())
    }
}

/// Resolve a visible target for C0 directed-input experiments.
///
/// This is intentionally not connected to the production `computer_*` tools.
/// C1 will own the session, app-profile, and action-lease checks that decide
/// whether this target may receive an event.
#[cfg(target_os = "macos")]
#[allow(dead_code)] // Exposed for the opt-in C0 native probe only.
pub(crate) fn resolve_target(pid: i32) -> Option<TargetWindow> {
    target::resolve(pid)
}

/// Whether the target still names the same running process and visible window.
#[cfg(target_os = "macos")]
#[allow(dead_code)] // Exposed for the opt-in C0 native probe only.
pub(crate) fn is_current_target(target: TargetWindow) -> bool {
    target::is_current(target)
}

#[cfg(not(target_os = "macos"))]
pub(crate) fn resolve_target(_pid: i32) -> Option<TargetWindow> {
    None
}

#[cfg(not(target_os = "macos"))]
pub(crate) fn is_current_target(_target: TargetWindow) -> bool {
    false
}

/// Where a target window sits on the agent display.
pub fn sandbox_origin(geom: &DisplayGeometry) -> (i32, i32) {
    (
        (geom.offset_x + WINDOW_INSET) as i32,
        (geom.offset_y + WINDOW_INSET) as i32,
    )
}

/// Launch `app_name`, or reuse its running instance, without stealing focus.
pub fn launch(app_name: &str) -> bool {
    if !is_safe_app_name(app_name) {
        return false;
    }
    let mut command = Command::new("/usr/bin/open");
    command.args(["-g", "-a", app_name]);
    run_bounded(command, COMMAND_TIMEOUT, MAX_OUTPUT_BYTES).is_ok_and(|output| output.is_success())
}

/// Move the front window once. True only when a window actually moved.
pub fn move_front_window(app_name: &str, x: i32, y: i32) -> bool {
    let Some(script) = placement_script(app_name, x, y) else {
        return false;
    };
    let mut command = Command::new("/usr/bin/osascript");
    command.arg("-e").arg(script);
    run_bounded(command, COMMAND_TIMEOUT, MAX_OUTPUT_BYTES).is_ok_and(|output| {
        output.is_success() && String::from_utf8_lossy(&output.stdout).trim() == PLACED
    })
}

/// Retry placement until a just-launched app shows its first window.
pub fn place_when_ready(app_name: &str, x: i32, y: i32) -> bool {
    let deadline = Instant::now() + PLACEMENT_DEADLINE;
    loop {
        if move_front_window(app_name, x, y) {
            return true;
        }
        if Instant::now() + PLACEMENT_INTERVAL >= deadline {
            return false;
        }
        thread::sleep(PLACEMENT_INTERVAL);
    }
}

fn placement_script(app_name: &str, x: i32, y: i32) -> Option<String> {
    is_safe_app_name(app_name).then(|| {
        format!(
            "tell application \"System Events\"\n\
             tell process \"{app_name}\"\n\
             if exists (window 1) then\n\
             set position of window 1 to {{{x}, {y}}}\n\
             return \"{PLACED}\"\n\
             end if\n\
             end tell\n\
             end tell\n\
             return \"missing\""
        )
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn target_identity_requires_nonzero_process_launch_and_window_values() {
        assert!(TargetProcess::new(0, 1).is_none());
        assert!(TargetProcess::new(42, 0).is_none());

        let process = TargetProcess::new(42, 1).expect("valid target process");
        assert!(TargetWindow::new(process, 0).is_none());

        let target = TargetWindow::new(process, 73).expect("valid target window");
        assert_eq!(target.pid(), 42);
        assert_eq!(target.window_id(), 73);
        assert_ne!(
            target,
            TargetWindow::new(TargetProcess::new(42, 2).unwrap(), 73).unwrap(),
            "a recycled PID must not match its former process"
        );
    }

    #[test]
    fn a_name_that_could_escape_the_script_is_never_placed_or_launched() {
        let hostile = "Notes\" to do shell script \"id";
        assert!(placement_script(hostile, 0, 0).is_none());
        assert!(!launch(hostile));
        assert!(!move_front_window(hostile, 0, 0));
    }

    #[test]
    fn placement_reports_whether_a_window_moved() {
        let script = placement_script("Calculator", 1562, 50).unwrap();
        assert!(script.contains("tell process \"Calculator\""));
        assert!(script.contains("set position of window 1 to {1562, 50}"));
        assert!(script.contains("return \"placed\""));
    }

    #[test]
    fn windows_land_inside_the_agent_display() {
        let geom = DisplayGeometry {
            offset_x: 1512.0,
            offset_y: 0.0,
            ..DisplayGeometry::default()
        };
        assert_eq!(sandbox_origin(&geom), (1562, 50));
    }
}
