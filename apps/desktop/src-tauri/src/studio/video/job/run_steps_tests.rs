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
    assert_eq!(reported, "helper_reported code=webkit_failed exit=Some(1)");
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
