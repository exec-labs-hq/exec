use super::run_steps::{map_helper_err, StepAbort};
use crate::studio::video::helper_types::HelperError;

fn tail_of(err: HelperError) -> Option<String> {
    match map_helper_err(err, &[], true) {
        StepAbort::Failed(_, _, tail) => tail,
        StepAbort::Cancelled => panic!("expected a failure"),
    }
}

#[test]
fn a_silent_helper_failure_still_says_how_it_ended() {
    let reported = tail_of(HelperError::HelperReported {
        code: "webkit_failed".into(),
        message: "free text that must not be kept".into(),
        exit_code: Some(1),
        stderr_tail: String::new(),
    })
    .unwrap();
    assert_eq!(
        reported,
        "helper_reported code=webkit_failed exit=Some(1) step=unlisted"
    );
    let ended = tail_of(HelperError::ProcessFailed {
        exit_code: Some(9),
        stderr_tail: String::new(),
    })
    .unwrap();
    assert_eq!(ended, "helper_ended process_failed exit=Some(9)");
}

#[test]
fn real_stderr_is_kept_untouched() {
    let tail = tail_of(HelperError::ProcessFailed {
        exit_code: Some(1),
        stderr_tail: "boom".into(),
    });
    assert_eq!(tail.as_deref(), Some("boom"));
}

#[test]
fn helper_reported_keeps_structured_code_alongside_framework_stderr() {
    let tail = tail_of(HelperError::HelperReported {
        code: "export_failed".into(),
        message: "free text that must not be kept".into(),
        exit_code: Some(3),
        stderr_tail: "IOServiceMatchingfailed for: AppleM2ScalerParavirtDriver\n".into(),
    })
    .unwrap();
    assert_eq!(
        tail,
        "IOServiceMatchingfailed for: AppleM2ScalerParavirtDriver\nhelper_reported code=export_failed exit=Some(3)"
    );
    assert!(!tail.contains("free text"));
}

#[test]
fn a_silent_webkit_failure_names_the_step_it_gave_up_on() {
    for (message, step) in [
        ("Motion page failed to load in time.", "page_load"),
        ("Motion page script execution failed.", "script"),
        ("Could not capture motion frame.", "snapshot"),
        ("Capture session is closed.", "session_closed"),
        ("Could not build motion capture URL.", "bad_url"),
    ] {
        let tail = tail_of(HelperError::HelperReported {
            code: "webkit_failed".into(),
            message: message.into(),
            exit_code: Some(3),
            stderr_tail: String::new(),
        })
        .unwrap();
        assert_eq!(
            tail,
            format!("helper_reported code=webkit_failed exit=Some(3) step={step}")
        );
    }
}

#[test]
fn only_webkit_failures_carry_a_step() {
    let tail = tail_of(HelperError::HelperReported {
        code: "export_failed".into(),
        message: "Motion page failed to load in time.".into(),
        exit_code: Some(4),
        stderr_tail: String::new(),
    })
    .unwrap();
    assert_eq!(tail, "helper_reported code=export_failed exit=Some(4)");
}
