//! System Settings privacy-pane handoff with bounded wait and structured diagnostics.

#[cfg(any(target_os = "macos", test))]
use std::process::Command;
#[cfg(any(target_os = "macos", test))]
use std::time::{Duration, Instant};

#[cfg(any(target_os = "macos", test))]
use super::PermissionKind;
#[cfg(any(target_os = "macos", test))]
use crate::reliability::ServiceError;

#[cfg(target_os = "macos")]
const SYSTEM_OPEN: &str = "/usr/bin/open";
#[cfg(target_os = "macos")]
const OPEN_SETTINGS_TIMEOUT: Duration = Duration::from_secs(2);

#[cfg(target_os = "macos")]
fn pane_url(kind: PermissionKind) -> &'static str {
    match kind {
        PermissionKind::Microphone => {
            "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone"
        }
        PermissionKind::Accessibility => {
            "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"
        }
        PermissionKind::ScreenRecording => {
            "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture"
        }
        PermissionKind::InputMonitoring => {
            "x-apple.systempreferences:com.apple.preference.security?Privacy_ListenEvent"
        }
    }
}

/// Open the matching System Settings pane without pretending it changes a
/// grant. This process runs only from a deliberate setup request.
#[cfg(target_os = "macos")]
pub(super) fn open_settings(kind: PermissionKind) -> Result<(), ServiceError> {
    let mut command = Command::new(SYSTEM_OPEN);
    command.arg(pane_url(kind));
    run_open_command(kind, &mut command, OPEN_SETTINGS_TIMEOUT)
}

#[cfg(any(target_os = "macos", test))]
fn run_open_command(
    kind: PermissionKind,
    command: &mut Command,
    timeout: Duration,
) -> Result<(), ServiceError> {
    let mut child = command.spawn().map_err(|error| {
        tracing::warn!(
            target: "permissions",
            kind = kind.as_str(),
            io_kind = ?error.kind(),
            "System Settings could not be spawned"
        );
        ServiceError::new("unavailable", "System Settings could not be opened.", true)
    })?;
    let deadline = Instant::now() + timeout;
    loop {
        match child.try_wait() {
            Ok(Some(status)) if status.success() => return Ok(()),
            Ok(Some(status)) => {
                tracing::warn!(
                    target: "permissions",
                    kind = kind.as_str(),
                    exit_code = status.code(),
                    "System Settings opener exited with failure"
                );
                return Err(ServiceError::new(
                    "unavailable",
                    "System Settings could not be opened.",
                    true,
                ));
            }
            Err(error) => {
                let _ = child.kill();
                let _ = child.wait();
                tracing::warn!(
                    target: "permissions",
                    kind = kind.as_str(),
                    io_kind = ?error.kind(),
                    "failed while waiting for System Settings opener"
                );
                return Err(ServiceError::new(
                    "unavailable",
                    "System Settings could not be opened.",
                    true,
                ));
            }
            Ok(None) if Instant::now() < deadline => {
                std::thread::sleep(Duration::from_millis(10));
            }
            Ok(None) => {
                let _ = child.kill();
                let _ = child.wait();
                tracing::warn!(
                    target: "permissions",
                    kind = kind.as_str(),
                    timeout_ms = timeout.as_millis() as u64,
                    "System Settings opener timed out"
                );
                return Err(ServiceError::new(
                    "timed_out",
                    "System Settings did not respond in time.",
                    true,
                ));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn spawn_failure_logs_structured_warning_without_leaking_command_path() {
        let mut outcome = None;
        let lines = exec_runtime_logging::capture_json_lines("test", || {
            let mut cmd = Command::new("/nonexistent/secret-person-path/open-settings-helper");
            outcome = Some(run_open_command(
                PermissionKind::Microphone,
                &mut cmd,
                Duration::from_millis(50),
            ));
        });

        let err = outcome.unwrap().expect_err("missing opener must fail");
        assert_eq!(err.code, "unavailable");
        assert!(err.retryable);
        assert_eq!(lines.len(), 1);
        assert_eq!(lines[0]["level"], "WARN");
        assert_eq!(lines[0]["component"], "permissions");
        assert_eq!(lines[0]["kind"], "microphone");
        assert_eq!(lines[0]["msg"], "System Settings could not be spawned");
        let raw = serde_json::to_string(&lines).unwrap();
        assert!(!raw.contains("secret-person-path"));
        assert!(!raw.contains("open-settings-helper"));
    }

    #[cfg(unix)]
    #[test]
    fn timeout_kills_opener_and_logs_structured_warning() {
        let mut outcome = None;
        let lines = exec_runtime_logging::capture_json_lines("test", || {
            let mut cmd = Command::new("/bin/sleep");
            cmd.arg("5");
            outcome = Some(run_open_command(
                PermissionKind::InputMonitoring,
                &mut cmd,
                Duration::from_millis(25),
            ));
        });

        let err = outcome.unwrap().expect_err("slow opener must time out");
        assert_eq!(err.code, "timed_out");
        assert!(err.retryable);
        assert_eq!(lines.len(), 1);
        assert_eq!(lines[0]["level"], "WARN");
        assert_eq!(lines[0]["component"], "permissions");
        assert_eq!(lines[0]["kind"], "input_monitoring");
        assert_eq!(lines[0]["timeout_ms"], 25);
        assert_eq!(lines[0]["msg"], "System Settings opener timed out");
    }
}
