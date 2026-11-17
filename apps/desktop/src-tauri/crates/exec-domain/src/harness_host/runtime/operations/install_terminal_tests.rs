use super::*;
use crate::operation::process::ProcessFailureKind;

fn output(code: Option<i32>, stderr: &str) -> ProcessOutput {
    ProcessOutput {
        exit_code: code,
        stdout: String::new(),
        stderr: stderr.into(),
        stdout_truncated: false,
        stderr_truncated: false,
    }
}

#[test]
fn automation_denial_has_an_actionable_error_without_exposing_stderr() {
    let failure = ProcessFailure {
        kind: ProcessFailureKind::Exit,
        error: Box::new(ServiceError::internal()),
        output: Some(output(
            Some(1),
            "private diagnostic: Not authorized to send Apple events. (-1743)",
        )),
    };
    let error = terminal_launch_result(Err(failure)).unwrap_err();
    assert_eq!(error.code, "harness_install_terminal_denied");
    assert!(!error.message.contains("private diagnostic"));
}

#[test]
fn launch_success_failure_and_timeout_are_classified() {
    assert!(terminal_launch_result(Ok(output(Some(0), ""))).is_ok());
    assert_eq!(
        terminal_launch_result(Ok(output(Some(1), "private path")))
            .unwrap_err()
            .code,
        "harness_install_launch_failed"
    );
    let failure = ProcessFailure {
        kind: ProcessFailureKind::HardTimeout,
        error: Box::new(ServiceError::internal()),
        output: None,
    };
    assert_eq!(
        terminal_launch_result(Err(failure)).unwrap_err().code,
        "harness_install_launch_failed"
    );
}

#[test]
fn installer_arguments_stay_literal_and_follow_the_osascript_option_separator() {
    let args = [OsString::from("a 'quoted' path ; $(touch NEVER)\n*.sh")];
    let actual = terminal_arguments("/bin/bash", &args);
    assert_eq!(
        &actual[2..],
        &[
            OsString::from("--"),
            OsString::from("/bin/bash"),
            args[0].clone()
        ]
    );
}
