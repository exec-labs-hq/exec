#![allow(clippy::unwrap_used, clippy::expect_used)]
//! `drive` failure paths over fake Effects (support in `drive_support`).
use std::sync::atomic::Ordering;

use super::drive_support::*;

#[tokio::test]
async fn a_known_cost_survives_a_later_install_failure_and_the_post_is_never_repeated() {
    let log: Log = Default::default();
    let effects = fake(&log, Some("0.27"), Some(1));
    let (result, cost) = run(&effects, &fences(&log, None), &plan(3, 0)).await;
    assert_eq!(result.unwrap_err().code, "unavailable");
    assert_eq!(cost.as_deref(), Some("0.27"));
    assert_eq!(
        effects.posts.load(Ordering::Acquire),
        1,
        "never a second purchase"
    );
    let progress = log
        .lock()
        .unwrap()
        .iter()
        .filter(|entry| entry.starts_with("progress:"))
        .count();
    assert_eq!(
        progress, 2,
        "initial plus one installed image, none after the failure"
    );
    assert!(effects.complete.lock().unwrap().is_none());
}

#[tokio::test]
async fn a_reported_zero_cost_is_kept_and_a_malformed_cost_is_unknown() {
    for (reported, expected) in [
        (Some("0"), Some("0")),
        (Some("0.00"), Some("0.00")),
        (Some("1e3"), None),
        (None, None),
    ] {
        let log: Log = Default::default();
        let effects = fake(&log, reported, None);
        let (result, cost) = run(&effects, &fences(&log, None), &plan(1, 0)).await;
        result.unwrap();
        assert_eq!(cost.as_deref(), expected);
    }
}

#[tokio::test]
async fn a_refusing_fence_before_the_post_sends_no_purchase() {
    let log: Log = Default::default();
    let effects = fake(&log, Some("0.27"), None);
    // Check 0 follows progress 0; check 1 is the one right before the post.
    let (result, cost) = run(&effects, &fences(&log, Some(1)), &plan(1, 0)).await;
    assert_eq!(result.unwrap_err().code, "unavailable");
    assert_eq!(effects.posts.load(Ordering::Acquire), 0);
    assert_eq!(cost, None);
}

#[tokio::test]
async fn a_refusing_fence_after_the_post_keeps_the_cost_and_installs_nothing() {
    let log: Log = Default::default();
    let effects = fake(&log, Some("0.27"), None);
    // Checks: 0 before refs, 1 before the post, 2 immediately after the response.
    let (result, cost) = run(&effects, &fences(&log, Some(2)), &plan(1, 0)).await;
    assert_eq!(result.unwrap_err().code, "unavailable");
    assert_eq!(effects.posts.load(Ordering::Acquire), 1);
    assert_eq!(cost.as_deref(), Some("0.27"));
    assert_eq!(effects.installs.load(Ordering::Acquire), 0);
    assert!(!log.lock().unwrap().iter().any(|entry| entry == "decode"));
}
