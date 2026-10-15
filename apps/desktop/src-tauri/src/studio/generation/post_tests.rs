#![allow(clippy::unwrap_used, clippy::expect_used)]
//! `post_under_deadline` against a real loopback server with real delayed waits (no AppHandle,
//! no provider, no charge). The "scoped future" is a real delayed bearer followed by the real
//! `send_authorized_checked` request, the same shape the Desktop scoped gateway runs.
//! `a_*` and `c_*` fail against a helper that ignores the deadline; `b_*` and `d_*` are controls.
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use exec_domain::cloud_api::{send_authorized_checked, ImageProfile, Request};
use exec_domain::reliability::ServiceError;

use super::effects::post_under_deadline;
use super::test_server::{Probe, Server};
use crate::studio::deadline::Deadline;

fn request() -> Request<'static> {
    Request::post(
        &["v1", "media", "images"],
        serde_json::json!({"prompt": "x"}),
    )
    .unwrap()
    .with_image_profile(ImageProfile::within(Duration::from_secs(30), 1).unwrap())
    .unwrap()
}

/// A real delayed bearer, then the real checked send: refresh time counts before HTTP starts.
async fn scoped(server: &Server, refresh: Duration) -> Result<Vec<u8>, ServiceError> {
    tokio::time::sleep(refresh).await;
    send_authorized_checked(&server.client, "fresh", request(), || Ok(())).await
}

#[tokio::test]
async fn a_delayed_bearer_and_reply_past_the_absolute_deadline_must_time_out() {
    let server = Server::start(Duration::from_millis(400));
    let started = Instant::now();
    let deadline = Deadline(started + Duration::from_millis(500));
    // 300 ms refresh + 400 ms reply = about 700 ms, while the 30 s relative profile alone allows it.
    let result = post_under_deadline(deadline, scoped(&server, Duration::from_millis(300))).await;
    let elapsed = started.elapsed();
    assert!(
        result.is_err() && elapsed < Duration::from_millis(650),
        "the POST outlived its absolute deadline: ok={} after {elapsed:?}",
        result.is_ok()
    );
    assert_eq!(result.unwrap_err().code, "timeout");
    assert!(server.accepted() <= 1, "never more than one POST");
}

#[tokio::test]
async fn b_a_fast_refresh_and_reply_inside_the_deadline_send_exactly_one_post() {
    let server = Server::start(Duration::from_millis(20));
    let deadline = Deadline(Instant::now() + Duration::from_secs(5));
    let body = post_under_deadline(deadline, scoped(&server, Duration::from_millis(10)))
        .await
        .unwrap();
    assert_eq!(body, b"{\"ok\":true}");
    assert_eq!(server.accepted(), 1);
}

#[tokio::test]
async fn c_a_refresh_that_outlasts_the_deadline_never_sends_a_post() {
    let server = Server::start(Duration::from_millis(10));
    let started = Instant::now();
    let deadline = Deadline(started + Duration::from_millis(150));
    let result = post_under_deadline(deadline, scoped(&server, Duration::from_millis(400))).await;
    // Give a late, wrongly dispatched request time to arrive before counting connections.
    tokio::time::sleep(Duration::from_millis(250)).await;
    assert!(
        result.is_err(),
        "the expired refresh still went on to succeed"
    );
    assert_eq!(result.unwrap_err().code, "timeout");
    assert_eq!(
        server.accepted(),
        0,
        "a POST was sent after the deadline expired during the refresh"
    );
}

#[tokio::test]
async fn d_the_owner_lives_until_the_scoped_future_ends() {
    let server = Server::start(Duration::from_millis(20));
    let dropped = Arc::new(AtomicBool::new(false));
    let probe = Probe(dropped.clone());
    let alive_midway = Arc::new(AtomicBool::new(false));
    let midway = alive_midway.clone();
    let seen = dropped.clone();
    let deadline = Deadline(Instant::now() + Duration::from_secs(5));
    let future = async {
        let _owner = probe; // moved into the same future the helper owns
        tokio::time::sleep(Duration::from_millis(60)).await;
        midway.store(!seen.load(Ordering::Acquire), Ordering::Release);
        send_authorized_checked(&server.client, "fresh", request(), || Ok(())).await
    };
    let result = post_under_deadline(deadline, future).await;
    assert!(result.is_ok());
    assert!(
        alive_midway.load(Ordering::Acquire),
        "the owner was released while the work still ran"
    );
    assert!(
        dropped.load(Ordering::Acquire),
        "the owner must be released once the work ends"
    );
}
