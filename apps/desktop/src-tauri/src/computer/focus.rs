//! Which application receives keystrokes.
//!
//! Keyboard input goes to the frontmost application, wherever its window is.
//! Checking it before every keystroke keeps an agent from typing into the
//! person's own work when the target application is not in front.

#[cfg(target_os = "macos")]
mod native {
    use std::thread;
    use std::time::{Duration, Instant};

    use objc2_app_kit::{NSApplicationActivationOptions, NSRunningApplication, NSWorkspace};

    use super::same_app;

    /// macOS switches applications asynchronously; this bounds the wait.
    const ACTIVATION_WAIT: Duration = Duration::from_millis(750);
    const ACTIVATION_POLL: Duration = Duration::from_millis(25);

    /// Matches the localized name or the bundle's file name, so "Calculator"
    /// also matches a localized system's "Rechner".
    fn is_app(app: &NSRunningApplication, app_name: &str) -> bool {
        let localized = app.localizedName().map(|name| name.to_string());
        let bundle = app
            .bundleURL()
            .and_then(|url| url.lastPathComponent())
            .map(|name| name.to_string());
        [localized, bundle]
            .into_iter()
            .flatten()
            .any(|name| same_app(&name, app_name))
    }

    /// Whether `app_name` (as passed to `computer_open`) is frontmost.
    pub fn is_frontmost(app_name: &str) -> bool {
        NSWorkspace::sharedWorkspace()
            .frontmostApplication()
            .is_some_and(|front| is_app(&front, app_name))
    }

    /// Bring `app_name` to the front and wait briefly for macOS to confirm.
    ///
    /// A harness that asks the person to approve each call moves focus back
    /// to Exec between a click and the typing that follows, so typing cannot
    /// rely on an earlier click. macOS may decline to switch when Exec is not
    /// the active application; the caller then refuses to type.
    pub fn bring_to_front(app_name: &str) -> bool {
        if is_frontmost(app_name) {
            return true;
        }
        let running = NSWorkspace::sharedWorkspace().runningApplications();
        let Some(app) = running.iter().find(|app| is_app(app, app_name)) else {
            return false;
        };
        if !app.activateWithOptions(NSApplicationActivationOptions::empty()) {
            return false;
        }
        let deadline = Instant::now() + ACTIVATION_WAIT;
        while Instant::now() < deadline {
            if is_frontmost(app_name) {
                return true;
            }
            thread::sleep(ACTIVATION_POLL);
        }
        false
    }
}

#[cfg(target_os = "macos")]
pub use native::{bring_to_front, is_frontmost};

#[cfg(not(target_os = "macos"))]
pub fn is_frontmost(_app_name: &str) -> bool {
    false
}

#[cfg(not(target_os = "macos"))]
pub fn bring_to_front(_app_name: &str) -> bool {
    false
}

fn same_app(running: &str, requested: &str) -> bool {
    let bare = |name: &str| {
        name.trim()
            .to_lowercase()
            .trim_end_matches(".app")
            .to_owned()
    };
    bare(running) == bare(requested)
}

#[cfg(test)]
mod tests {
    use super::same_app;

    #[test]
    fn names_match_with_or_without_the_bundle_suffix() {
        assert!(same_app("Calculator.app", "Calculator"));
        assert!(same_app("Calculator", "calculator.app"));
        assert!(same_app("Calculator.APP", "calculator"));
        assert!(!same_app("Google Chrome", "Calculator"));
    }
}
