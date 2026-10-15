#![allow(clippy::unwrap_used, clippy::expect_used)]
//! `get_under_deadline` against a real loopback server and a real delayed bearer (contracts 13.7).
use std::time::{Duration, Instant};

use exec_domain::cloud_api::{send_authorized_checked, Request};
use exec_domain::reliability::ServiceError;

use super::catalog::get_under_deadline;
use super::test_server::Server;
use crate::studio::deadline::Deadline;

async fn scoped(server: &Server, refresh: Duration) -> Result<Vec<u8>, ServiceError> {
    tokio::time::sleep(refresh).await;
    let query = [("kind", "image".to_owned())];
    let request = Request::get(&["v1", "media", "models"]).with_query(&query);
    send_authorized_checked(&server.client, "fresh", request, || Ok(())).await
}

#[tokio::test]
async fn a_slow_refresh_and_reply_past_the_admission_deadline_time_out() {
    let server = Server::start(Duration::from_millis(400));
    let started = Instant::now();
    let deadline = Deadline(started + Duration::from_millis(500));
    let result = get_under_deadline(deadline, scoped(&server, Duration::from_millis(300))).await;
    let elapsed = started.elapsed();
    assert!(
        result.is_err() && elapsed < Duration::from_millis(650),
        "the catalog GET outlived its deadline: ok={} after {elapsed:?}",
        result.is_ok()
    );
    let error = result.unwrap_err();
    assert_eq!(error.code, "timeout");
    assert_ne!(
        error.message, "The image request timed out.",
        "a GET is not a purchase"
    );
}

#[tokio::test]
async fn b_a_fast_get_inside_the_deadline_sends_one_request_and_returns_the_body() {
    let server = Server::start(Duration::from_millis(20));
    let deadline = Deadline(Instant::now() + Duration::from_secs(5));
    let body = get_under_deadline(deadline, scoped(&server, Duration::from_millis(10)))
        .await
        .unwrap();
    assert_eq!(body, b"{\"ok\":true}");
    assert_eq!(server.accepted(), 1);
}

#[tokio::test]
async fn c_a_refresh_that_outlasts_the_deadline_sends_nothing() {
    let server = Server::start(Duration::from_millis(10));
    let deadline = Deadline(Instant::now() + Duration::from_millis(150));
    let result = get_under_deadline(deadline, scoped(&server, Duration::from_millis(400))).await;
    tokio::time::sleep(Duration::from_millis(250)).await;
    assert_eq!(result.unwrap_err().code, "timeout");
    assert_eq!(
        server.accepted(),
        0,
        "a GET was sent after the deadline expired"
    );
}
