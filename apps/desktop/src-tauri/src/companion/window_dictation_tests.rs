use std::time::{Duration, Instant};

use super::{
    decide_exit, plan_idle, settle_size, should_hide_now, ExitDecision, IdlePlan, EXIT, FULL,
    LAUNCHER,
};

#[test]
fn corner_dictation_builds_and_keeps_the_launcher_tab_across_220ms_even_when_launcher_is_off() {
    assert_eq!(
        plan_idle(false, false, 0, false, true, false),
        IdlePlan::ShowLauncher { build: true },
        "missing companion window must be built on demand for corner dictation when launcher is disabled"
    );
    assert_eq!(
        plan_idle(true, true, LAUNCHER.0, false, true, false),
        IdlePlan::ShowLauncher { build: false },
        "an existing 40x32 tab stays visible immediately while corner dictation owns it"
    );

    // Full call pill shrinking back while corner dictation is active survives the 220ms EXIT timer.
    let plan = plan_idle(true, true, 250, false, true, false);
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
            true,
            false,
        ),
        ExitDecision::Pending(Duration::from_millis(120))
    );
    assert_eq!(
        decide_exit(t0 + EXIT, deadline, 4, 4, false, false, true, false),
        ExitDecision::ShowLauncher,
        "after 220ms EXIT, companion must stay visible at LAUNCHER (40, 32) instead of hiding"
    );
    assert_eq!(
        decide_exit(t0 + EXIT, deadline, 4, 4, false, false, false, false),
        ExitDecision::HideWindow,
        "once corner dictation is dismissed and launcher is off, 220ms EXIT hides the window"
    );
}

#[test]
fn hide_and_settle_respect_corner_dictation_ownership() {
    assert!(
        !should_hide_now(false, false, true, false),
        "window::hide must not hide companion while corner dictation is active"
    );
    assert!(!should_hide_now(false, false, false, true));
    assert!(should_hide_now(false, false, false, false));
    assert_eq!(settle_size(false, false, true, false), Some(LAUNCHER));
    assert_eq!(settle_size(false, false, true, true), Some(FULL));
    assert_eq!(settle_size(false, false, false, false), None);
}

#[test]
fn unconfigured_dictation_corner_sizes_companion_to_full_and_fades_cleanly() {
    assert_eq!(
        plan_idle(false, false, 0, false, true, true),
        IdlePlan::ShowFull { build: true },
        "missing companion window builds at FULL (250x120) when NotConfigured pill is shown"
    );
    assert_eq!(
        plan_idle(true, true, LAUNCHER.0, true, true, true),
        IdlePlan::ShowFull { build: false },
        "existing 40x32 launcher expands immediately to FULL for NotConfigured pill"
    );
    let t0 = Instant::now();
    let deadline = t0 + EXIT;
    assert_eq!(
        decide_exit(t0 + EXIT, deadline, 7, 7, false, true, true, true),
        ExitDecision::Stale,
        "an older exit timer must never shrink the window while dictation_full is active"
    );
}
