//! macOS Terminal launcher for vendor installs.
//!
//! Opens one new Terminal window running the install, in the person's own login
//! shell so their PATH applies. Each argument is quoted by AppleScript's
//! `quoted form of`, so argument contents cannot become shell syntax.
//!
//! On a cold launch Terminal's own startup window is reused, so Exec never
//! leaves a blank twin window behind.

use std::ffi::OsString;
use std::time::Duration;

use crate::operation::policy::OperationPolicy;
use crate::operation::process::{self, ProcessFailure, ProcessOutput, ProcessSpec};
use crate::reliability::ServiceError;

const INSTALL_SCRIPT_POLICY: OperationPolicy = OperationPolicy {
    inactivity_timeout: Duration::from_secs(18),
    hard_timeout: Duration::from_secs(20),
    cancel_grace: Duration::from_secs(1),
    cleanup_timeout: Duration::from_secs(2),
};

const APPLESCRIPT_RUN_IN_NEW_WINDOW: &str = r#"on run argv
  set quotedParts to {}
  repeat with idx from 1 to (count of argv)
    set end of quotedParts to quoted form of (item idx of argv as text)
  end repeat
  set AppleScript's text item delimiters to " "
  set cmdText to quotedParts as text
  set wasRunning to application "Terminal" is running
  tell application "Terminal"
    if not wasRunning then
      activate
      repeat 25 times
        if (count of windows) > 0 then exit repeat
        delay 0.04
      end repeat
    end if
    if not wasRunning and (count of windows) > 0 then
      do script cmdText in front window
    else
      do script cmdText
    end if
    activate
  end tell
end run"#;

pub(super) async fn launch_in_new_macos_terminal(
    program: &str,
    args: &[OsString],
) -> Result<(), ServiceError> {
    terminal_launch_result(
        process::run(
            ProcessSpec::new("/usr/bin/osascript", INSTALL_SCRIPT_POLICY)
                .args(terminal_arguments(program, args))
                .output_limit_bytes(16 * 1024),
            None,
        )
        .await,
    )
}

fn terminal_arguments(program: &str, args: &[OsString]) -> Vec<OsString> {
    let mut osascript_args: Vec<OsString> = vec![
        "-e".into(),
        APPLESCRIPT_RUN_IN_NEW_WINDOW.into(),
        "--".into(),
        program.into(),
    ];
    osascript_args.extend_from_slice(args);
    osascript_args
}

fn terminal_launch_result(
    result: Result<ProcessOutput, ProcessFailure>,
) -> Result<(), ServiceError> {
    let diagnostic = match &result {
        Ok(output) => Some(output),
        Err(failure) => failure.output.as_ref(),
    };
    if diagnostic.is_some_and(|output| output.stderr.contains("(-1743)")) {
        return Err(ServiceError::new(
            "harness_install_terminal_denied",
            "Allow Exec to control Terminal in System Settings > Privacy & Security > Automation, then try again.",
            true,
        ));
    }
    result
        .ok()
        .filter(|out| out.exit_code == Some(0))
        .map(|_| ())
        .ok_or_else(|| {
            ServiceError::new(
                "harness_install_launch_failed",
                "Exec could not open Terminal to install this coding agent.",
                true,
            )
        })
}

#[cfg(test)]
#[path = "install_terminal_tests.rs"]
mod tests;
