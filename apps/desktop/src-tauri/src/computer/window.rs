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

mod target;
#[allow(unused_imports)]
pub(crate) use target::{is_current_target, resolve_target, TargetProcess, TargetWindow};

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
    move_with_readback(app_name, x, y, None, COMMAND_TIMEOUT)
}

pub fn move_onto_display(app_name: &str, geometry: &DisplayGeometry) -> bool {
    if !geometry.is_virtual || !geometry.is_ready() {
        return false;
    }
    let (x, y) = sandbox_origin(geometry);
    move_with_readback(app_name, x, y, Some(geometry), COMMAND_TIMEOUT)
}

fn move_with_readback(
    app_name: &str,
    x: i32,
    y: i32,
    geometry: Option<&DisplayGeometry>,
    timeout: Duration,
) -> bool {
    let Some(script) = placement_script(app_name, x, y, geometry) else {
        return false;
    };
    let mut command = Command::new("/usr/bin/osascript");
    command.arg("-e").arg(script);
    run_bounded(command, timeout, MAX_OUTPUT_BYTES).is_ok_and(|output| {
        output.is_success()
            && placement_confirmed(&String::from_utf8_lossy(&output.stdout), x, y, geometry)
    })
}

/// The command and all retries share one deadline.
pub fn place_when_ready(
    app_name: &str,
    geometry: &DisplayGeometry,
    cancelled: impl Fn() -> bool,
) -> bool {
    if !geometry.is_virtual || !geometry.is_ready() {
        return false;
    }
    let (x, y) = sandbox_origin(geometry);
    let deadline = Instant::now() + PLACEMENT_DEADLINE;
    loop {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() || cancelled() {
            return false;
        }
        if move_with_readback(
            app_name,
            x,
            y,
            Some(geometry),
            remaining.min(COMMAND_TIMEOUT),
        ) {
            return !cancelled();
        }
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining <= PLACEMENT_INTERVAL {
            return false;
        }
        thread::sleep(PLACEMENT_INTERVAL);
    }
}

fn placement_script(
    app_name: &str,
    x: i32,
    y: i32,
    geometry: Option<&DisplayGeometry>,
) -> Option<String> {
    let fit = geometry.map(|g| format!(
        "set {{currentWidth, currentHeight}} to size of window 1\nif currentWidth > {width} or currentHeight > {height} then\nif currentWidth > {width} then set currentWidth to {width}\nif currentHeight > {height} then set currentHeight to {height}\nset size of window 1 to {{currentWidth, currentHeight}}\nend if",
        width = (g.width - 2.0 * WINDOW_INSET).max(1.0) as i32,
        height = (g.height - 2.0 * WINDOW_INSET).max(1.0) as i32,
    )).unwrap_or_default();
    is_safe_app_name(app_name).then(|| format!(r#"tell application "System Events"
    tell process "{app_name}"
        if exists (window 1) then
            {fit}
            set position of window 1 to {{{x}, {y}}}
            set actualPosition to position of window 1
            set actualSize to size of window 1
            return (item 1 of actualPosition as text) & "," & (item 2 of actualPosition as text) & "," & (item 1 of actualSize as text) & "," & (item 2 of actualSize as text)
        end if
    end tell
end tell
return "missing""#))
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
        assert!(placement_script(hostile, 0, 0, None).is_none());
        assert!(!launch(hostile));
        assert!(!move_front_window(hostile, 0, 0));
    }

    #[test]
    fn placement_reports_whether_a_window_moved() {
        let script = placement_script("Calculator", 1562, 50, None).unwrap();
        assert!(script.contains("tell process \"Calculator\""));
        assert!(script.contains("set position of window 1 to {1562, 50}"));
        assert!(script.contains("actualPosition"));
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

fn placement_confirmed(output: &str, x: i32, y: i32, geometry: Option<&DisplayGeometry>) -> bool {
    let values = output
        .trim()
        .split(',')
        .map(|v| v.trim().parse::<i64>())
        .collect::<Result<Vec<_>, _>>();
    let Ok(values) = values else {
        return false;
    };
    let [actual_x, actual_y, width, height] = values.as_slice() else {
        return false;
    };
    if (geometry.is_none() && (*actual_x != i64::from(x) || *actual_y != i64::from(y)))
        || *width <= 0
        || *height <= 0
    {
        return false;
    }
    geometry.is_none_or(|g| {
        g.is_virtual
            && g.is_ready()
            && (*actual_x as f64) >= g.offset_x
            && (*actual_y as f64) >= g.offset_y
            && (*actual_x as f64 + *width as f64) <= g.offset_x + g.width
            && (*actual_y as f64 + *height as f64) <= g.offset_y + g.height
    })
}
#[cfg(test)]
mod readback_tests {
    use super::*;
    #[test]
    fn command_acknowledgement_without_window_bounds_is_not_success() {
        assert!(!placement_confirmed("placed", 1562, 50, None));
    }
    #[test]
    fn readback_requires_actual_position_and_full_containment() {
        let display = DisplayGeometry {
            is_virtual: true,
            offset_x: 1512.0,
            width: 1920.0,
            height: 1080.0,
            ..DisplayGeometry::default()
        };
        assert!(placement_confirmed(
            "1562,50,800,600",
            1562,
            50,
            Some(&display)
        ));
        assert!(placement_confirmed(
            "1580,60,800,600",
            1562,
            50,
            Some(&display)
        ));
        assert!(!placement_confirmed(
            "120,120,800,600",
            1562,
            50,
            Some(&display)
        ));
        assert!(!placement_confirmed(
            "1562,50,2000,600",
            1562,
            50,
            Some(&display)
        ));
        assert!(!placement_confirmed(
            "1562,50,0,600",
            1562,
            50,
            Some(&display)
        ));
    }
}
