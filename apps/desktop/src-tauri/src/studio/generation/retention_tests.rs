#![allow(clippy::unwrap_used, clippy::expect_used)]
//! Paid-result retention (contracts 13.9): a paid image is never lost because the starting
//! client closed while the purchase was in flight.
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use super::drive_support::*;

#[tokio::test]
async fn a_client_closing_mid_purchase_does_not_lose_the_paid_images() {
    let log: Log = Default::default();
    let closed = Arc::new(AtomicBool::new(false));
    let effects = fake(&log, Some("0.27"), None);
    *effects.client_closes_on_post.lock().unwrap() = Some(closed.clone());
    let (result, cost) = run(&effects, &lease_fences(&log, &closed), &plan(2, 0)).await;
    assert!(
        closed.load(Ordering::Acquire),
        "the client closed during the POST"
    );
    result.expect("the paid result is stored and the placeholders completed");
    assert_eq!(cost.as_deref(), Some("0.27"));
    assert_eq!(effects.installs.load(Ordering::Acquire), 2);
    let complete = effects.complete.lock().unwrap().clone().expect("completed");
    assert_eq!(complete["outputs"].as_array().unwrap().len(), 2);
    assert_eq!(
        effects.posts.load(Ordering::Acquire),
        1,
        "never a second purchase"
    );
}

#[tokio::test]
async fn a_client_closed_before_the_purchase_still_buys_nothing() {
    let log: Log = Default::default();
    let closed = Arc::new(AtomicBool::new(true));
    let effects = fake(&log, Some("0.27"), None);
    let (result, _) = run(&effects, &lease_fences(&log, &closed), &plan(1, 0)).await;
    assert_eq!(result.unwrap_err().code, "unavailable");
    assert_eq!(effects.posts.load(Ordering::Acquire), 0);
}

#[tokio::test]
async fn the_mcp_recheck_gates_every_effect_until_the_purchase_and_never_after() {
    use std::time::{Duration, Instant};

    use crate::studio::{deadline::Deadline, host::errors};
    let log: Log = Default::default();
    let mut fences = fences(&log, None);
    let recheck: super::job::Recheck = Arc::new(|_| Box::pin(async { Err(errors::unavailable()) }));
    fences.recheck = Some(recheck);
    let deadline = Deadline(Instant::now() + Duration::from_secs(60));
    assert!(
        fences.check_at(deadline).await.is_err(),
        "the session ended before the purchase"
    );
    fences.retain_paid();
    assert!(fences.is_retained());
    fences
        .check_at(deadline)
        .await
        .expect("a retained job outlives its session");
}
