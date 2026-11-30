use std::time::{Duration, Instant};

use super::{
    decide_exit, plan_idle, settle_size, should_hide_now, ExitDecision, IdlePlan, EXIT, LAUNCHER,
};

#[test]
fn corner_dictation_builds_and_keeps_the_launcher_tab_across_220ms_even_when_launcher_is_off() {
    assert_eq!(
        plan_idle(false, false, 0, false, true),
        IdlePlan::ShowLauncher { build: true },
        "missing companion window must be built on demand for corner dictation when launcher is disabled"
    );
    assert_eq!(
        plan_idle(true, true, LAUNCHER.0, false, true),
        IdlePlan::ShowLauncher { build: false },
        "an existing 40x32 tab stays visible immediately while corner dictation owns it"
    );

    // Full call pill shrinking back while corner dictation is active survives the 220ms EXIT timer.
    let plan = plan_idle(true, true, 250, false, true);
    assert_eq!(
        plan,
        IdlePlan::WaitExit {
            deadline_after: EXIT
        }
    );
    let t0 = Instant::now();
    let deadline = t0 + EXIT;
    assert_eq!(
        decide_exit(
            t0 + Duration::from_millis(100),
            deadline,
            4,
            4,
            false,
            false,
            true
        ),
        ExitDecision::Pending(Duration::from_millis(120))
    );
    assert_eq!(
        decide_exit(t0 + EXIT, deadline, 4, 4, false, false, true),
        ExitDecision::ShowLauncher,
        "after 220ms EXIT, companion must stay visible at LAUNCHER (40, 32) instead of hiding"
    );
    assert_eq!(
        decide_exit(t0 + EXIT, deadline, 4, 4, false, false, false),
        ExitDecision::HideWindow,
        "once corner dictation is dismissed and launcher is off, 220ms EXIT hides the window"
    );
}

#[test]
fn hide_and_settle_respect_corner_dictation_ownership() {
    assert!(
        !should_hide_now(false, false, true),
        "window::hide must not hide companion while corner dictation is active"
    );
    assert!(should_hide_now(false, false, false));
    assert_eq!(settle_size(false, false, true), Some(LAUNCHER));
    assert_eq!(settle_size(false, false, false), None);
}
