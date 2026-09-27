use std::time::Duration;

use super::{
    admit_release_retry, retry_owner, retry_release_close, should_restart_after_retry,
    CloseRetryOwner, ReleaseRetryAdmission, ReleaseRetryAttempt, ReleaseRetryOutcome,
    ReleaseRetryResult,
};
use crate::browser::BrowserState;

#[test]
fn a_tab_close_retry_becomes_the_recovery_owner_over_a_page_release() {
    let state = BrowserState::default();

    assert_eq!(
        admit_release_retry(&state, "browser-1", CloseRetryOwner::PageRelease),
        ReleaseRetryAdmission::Scheduled
    );
    assert_eq!(
        admit_release_retry(&state, "browser-1", CloseRetryOwner::TabClose),
        ReleaseRetryAdmission::AlreadyScheduled
    );

    assert_eq!(
        retry_owner(&state, "browser-1"),
        Some(CloseRetryOwner::TabClose)
    );
}

#[test]
fn release_close_reports_each_bounded_retry_until_one_succeeds() {
    let mut attempts = 0;
    let mut waited = Vec::new();
    let mut outcomes = Vec::new();

    assert_eq!(
        retry_release_close(
            &[Duration::from_millis(1), Duration::from_millis(2)],
            |delay| waited.push(delay),
            || {
                attempts += 1;
                if attempts == 2 {
                    Ok(ReleaseRetryAttempt::Closed)
                } else {
                    Err("first close failed".to_owned())
                }
            },
            |outcome| outcomes.push(outcome),
        ),
        ReleaseRetryResult::Closed
    );

    assert_eq!(attempts, 2);
    assert_eq!(waited, [Duration::from_millis(1), Duration::from_millis(2)]);
    assert_eq!(
        outcomes,
        [
            ReleaseRetryOutcome::Failed {
                attempt: 1,
                error: "first close failed".to_owned(),
            },
            ReleaseRetryOutcome::Released { attempt: 2 },
        ]
    );
}

#[test]
fn release_close_reports_each_failure_when_the_bounded_policy_exhausts() {
    let mut attempts = 0;
    let mut outcomes = Vec::new();

    assert_eq!(
        retry_release_close(
            &[Duration::ZERO, Duration::ZERO],
            |_| {},
            || {
                attempts += 1;
                Err(format!("close failed {attempts}"))
            },
            |outcome| outcomes.push(outcome),
        ),
        ReleaseRetryResult::Retained {
            attempt: 2,
            error: "close failed 2".to_owned(),
        }
    );

    assert_eq!(attempts, 2);
    assert_eq!(outcomes.len(), 3);
    assert_eq!(
        &outcomes[..2],
        [
            ReleaseRetryOutcome::Failed {
                attempt: 1,
                error: "close failed 1".to_owned(),
            },
            ReleaseRetryOutcome::Failed {
                attempt: 2,
                error: "close failed 2".to_owned(),
            },
        ]
    );
    assert_eq!(
        outcomes[2],
        ReleaseRetryOutcome::Retained {
            attempt: 2,
            error: "close failed 2".to_owned(),
        }
    );
}

#[test]
fn console_reload_retry_exhaustion_forces_a_controlled_restart() {
    let exhausted = retry_release_close(
        &[Duration::ZERO],
        |_| {},
        || Err("WebKit close failed".to_owned()),
        |_| {},
    );

    assert!(matches!(exhausted, ReleaseRetryResult::Retained { .. }));
    assert!(should_restart_after_retry(
        CloseRetryOwner::ConsoleReload,
        &exhausted
    ));
    assert!(!should_restart_after_retry(
        CloseRetryOwner::Reload,
        &exhausted
    ));
}

#[test]
fn release_close_does_not_touch_a_page_after_a_newer_owner_cancels_it() {
    let mut outcomes = Vec::new();

    assert_eq!(
        retry_release_close(
            &[Duration::ZERO],
            |_| {},
            || Ok(ReleaseRetryAttempt::Cancelled),
            |outcome| outcomes.push(outcome),
        ),
        ReleaseRetryResult::Cancelled
    );

    assert!(outcomes.is_empty());
}
