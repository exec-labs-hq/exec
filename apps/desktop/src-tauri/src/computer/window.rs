//! Launch a target application and move its front window onto a display.
//!
//! Exec owns these privileged steps so agents never launch processes or build
//! AppleScript themselves. Every name passes `is_safe_app_name` before it
//! reaches a command line, and every command and retry loop is time-bounded.

use std::process::Command;
use std::thread;
use std::time::{Duration, Instant};

use exec_domain::common::bounded_command::run_bounded;

use super::display::DisplayGeometry;
use super::is_safe_app_name;

const COMMAND_TIMEOUT: Duration = Duration::from_secs(5);
const PLACEMENT_DEADLINE: Duration = Duration::from_secs(5);
const PLACEMENT_INTERVAL: Duration = Duration::from_millis(200);
const MAX_OUTPUT_BYTES: usize = 4_096;
const WINDOW_INSET: f64 = 50.0;
const PLACED: &str = "placed";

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
