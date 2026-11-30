#![allow(clippy::unwrap_used, clippy::expect_used)]
//! Owning tests for the trusted image profile (contracts 13.1) over a real
//! loopback HTTP fixture. The ordinary-client controls are pre-existing behavior
//! and must hold before and after the profile exists.

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use super::test_server::{declared_only, response, Reply, Server};
use super::{
    send_authorized, send_authorized_checked, CloudApiClient, ImageProfile, Request,
    IMAGE_ERROR_MAX_BYTES, IMAGE_POST_DEADLINE,
};
use crate::reliability::ServiceError;

const KEY: &str = "gen_0123456789abcdef";
const MIB: usize = 1024 * 1024;

fn profile(count: u8) -> ImageProfile {
    ImageProfile::within(Duration::from_secs(60), count).unwrap()
}

fn image_request(profile: ImageProfile) -> Request<'static> {
    let headers: &'static [(&'static str, String)] =
        Box::leak(Box::new([("Idempotency-Key", KEY.to_string())]));
    Request::post(
        &["v1", "media", "images"],
        serde_json::json!({"prompt": "x"}),
    )
    .unwrap()
    .with_headers(headers)
    .with_image_profile(profile)
    .unwrap()
}

fn refusal(result: Result<Request<'_>, ServiceError>) -> String {
    match result {
        Err(error) => error.code,
        Ok(_) => panic!("the image profile was accepted"),
    }
}

#[test]
fn profile_counts_remaining_time_and_response_caps_follow_the_contract() {
    assert_eq!(
        ImageProfile::within(Duration::from_secs(10), 1)
            .unwrap()
            .deadline(),
        Duration::from_secs(10)
    );
    assert_eq!(
        ImageProfile::within(Duration::from_secs(300), 4)
            .unwrap()
            .deadline(),
        IMAGE_POST_DEADLINE
    );
    for count in [0u8, 5] {
        assert_eq!(
            ImageProfile::within(Duration::from_secs(1), count)
                .unwrap_err()
                .code,
            "invalid_request"
        );
    }
    assert_eq!(
        ImageProfile::within(Duration::ZERO, 1).unwrap_err().code,
        "timeout"
    );
    // Independent statement of the contract: count * ceil(50 MiB / 3) * 4 + 64 KiB.
    for count in 1..=4usize {
        let expected = count * ((50 * MIB).div_ceil(3)) * 4 + 64 * 1024;
        assert_eq!(profile(count as u8).success_max_bytes(), expected);
    }
    assert_eq!(profile(4).success_max_bytes(), 279_685_808);
}

#[test]
fn the_profile_applies_only_to_a_body_post_to_exactly_the_image_path() {
    let p = profile(1);
    assert_eq!(
        refusal(Request::get(&["v1", "media", "images"]).with_image_profile(p)),
        "invalid_request"
    );
    let body = || serde_json::json!({});
    assert_eq!(
        refusal(
            Request::post(&["v1", "media", "models"], body())
                .unwrap()
                .with_image_profile(p)
        ),
        "invalid_request"
    );
    assert_eq!(
        refusal(
            Request::post(&["v1", "media", "images", "x"], body())
                .unwrap()
                .with_image_profile(p)
        ),
        "invalid_request"
    );
    assert_eq!(
        refusal(
            Request::put(&["v1", "media", "images"], body())
                .unwrap()
                .with_image_profile(p)
        ),
        "invalid_request"
    );
    assert!(Request::post(&["v1", "media", "images"], body())
        .unwrap()
        .with_image_profile(p)
        .is_ok());
}

#[tokio::test]
async fn control_the_ordinary_client_still_follows_redirects() {
    let _isolated = super::metrics_isolation::shared();
    let server = Server::start(|index, _| match index {
        0 => Reply::Raw(response("302 Found", "Location: /b\r\n", b"")),
        _ => Reply::Raw(response("200 OK", "", b"{\"ok\":true}")),
    });
    let client = CloudApiClient::new(&server.base).unwrap();
    let body = send_authorized(&client, "token", Request::get(&["a"]))
        .await
        .unwrap();
    assert_eq!(body, b"{\"ok\":true}");
    assert_eq!(server.requests(), 2);
}

#[tokio::test]
async fn an_image_post_is_sent_once_and_a_redirect_is_a_failed_response() {
    let _isolated = super::metrics_isolation::shared();
    let server = Server::start(|index, _| match index {
        0 => Reply::Raw(response(
            "307 Temporary Redirect",
            "Location: /v1/media/images\r\n",
            b"",
        )),
        _ => Reply::Raw(response("200 OK", "", b"{\"images\":[]}")),
    });
    let client = CloudApiClient::new(&server.base).unwrap();
    let error = send_authorized(&client, "token", image_request(profile(1)))
        .await
        .unwrap_err();
    assert_eq!(error.code, "cloud_request_failed");
    assert_eq!(
        server.requests(),
        1,
        "the purchase was repeated after a redirect"
    );
    let seen = server.seen.lock().unwrap();
    assert!(seen[0].request_line.starts_with("POST /v1/media/images "));
    let header = |name: &str| {
        seen[0]
            .headers
            .iter()
            .find(|(n, _)| n == name)
            .map(|(_, v)| v.clone())
    };
    assert_eq!(header("idempotency-key").as_deref(), Some(KEY));
    assert_eq!(header("authorization").as_deref(), Some("Bearer token"));
}

#[tokio::test]
async fn declared_oversize_is_refused_before_any_body_for_success_and_failure() {
    let _isolated = super::metrics_isolation::shared();
    let cap = profile(1).success_max_bytes();
    for (status, declared) in [
        ("200 OK", cap + 1),
        ("500 Internal Server Error", IMAGE_ERROR_MAX_BYTES + 1),
    ] {
        let server = Server::start(move |_, _| Reply::Raw(declared_only(status, declared)));
        let client = CloudApiClient::new(&server.base).unwrap();
        let error = send_authorized(&client, "token", image_request(profile(1)))
            .await
            .unwrap_err();
        assert_eq!(error.code, "cloud_response_too_large", "{status}");
    }
}

#[tokio::test]
async fn failure_envelopes_keep_their_reviewed_error_and_larger_success_is_admitted() {
    let _isolated = super::metrics_isolation::shared();
    let envelope =
        br#"{"error":{"code":"budget_exceeded","message":"Limit reached.","retryable":false}}"#;
    let server =
        Server::start(move |_, _| Reply::Raw(response("402 Payment Required", "", envelope)));
    let client = CloudApiClient::new(&server.base).unwrap();
    let error = send_authorized(&client, "token", image_request(profile(1)))
        .await
        .unwrap_err();
    assert_eq!(error.code, "budget_exceeded");

    let big = vec![b'a'; 3 * MIB];
    let server = Server::start({
        let big = big.clone();
        move |_, _| Reply::Raw(response("200 OK", "", &big))
    });
    let client = CloudApiClient::new(&server.base).unwrap();
    let body = send_authorized(&client, "token", image_request(profile(1)))
        .await
        .unwrap();
    assert_eq!(body.len(), 3 * MIB);
}

#[tokio::test]
async fn control_the_ordinary_response_cap_is_unchanged() {
    let _isolated = super::metrics_isolation::shared();
    let big = vec![b'a'; 3 * MIB];
    let server = Server::start(move |_, _| Reply::Raw(response("200 OK", "", &big)));
    let client = CloudApiClient::new(&server.base).unwrap();
    let error = send_authorized(&client, "token", Request::get(&["big"]))
        .await
        .unwrap_err();
    assert_eq!(error.code, "cloud_response_too_large");
}

#[tokio::test]
async fn a_refusing_dispatch_hook_sends_nothing() {
    let _isolated = super::metrics_isolation::shared();
    let server = Server::start(|_, _| Reply::Raw(response("200 OK", "", b"{}")));
    let client = CloudApiClient::new(&server.base).unwrap();
    let error = send_authorized_checked(&client, "token", image_request(profile(1)), || {
        Err(ServiceError::new(
            "account_changed",
            "Your account changed. Try again.",
            false,
        ))
    })
    .await
    .unwrap_err();
    assert_eq!(error.code, "account_changed");
    assert_eq!(server.accepted.load(std::sync::atomic::Ordering::SeqCst), 0);
    assert_eq!(server.requests(), 0);
}

#[tokio::test]
async fn the_dispatch_hook_runs_once_immediately_before_the_send() {
    let _isolated = super::metrics_isolation::shared();
    let events: Arc<Mutex<Vec<&'static str>>> = Arc::default();
    let recorded = events.clone();
    let server = Server::start(move |_, _| {
        recorded.lock().unwrap().push("request");
        Reply::Raw(response("200 OK", "", b"{}"))
    });
    let client = CloudApiClient::new(&server.base).unwrap();
    let hook_events = events.clone();
    send_authorized_checked(&client, "token", image_request(profile(1)), move || {
        hook_events.lock().unwrap().push("hook");
        Ok(())
    })
    .await
    .unwrap();
    assert_eq!(events.lock().unwrap().as_slice(), ["hook", "request"]);
}

#[tokio::test]
async fn the_remaining_deadline_bounds_a_silent_server_and_is_not_retried() {
    let _isolated = super::metrics_isolation::shared();
    let server = Server::start(|_, _| Reply::Hold);
    let client = CloudApiClient::new(&server.base).unwrap();
    let short = ImageProfile::within(Duration::from_millis(150), 1).unwrap();
    let started = Instant::now();
    let error = send_authorized(&client, "token", image_request(short))
        .await
        .unwrap_err();
    assert_eq!(error.code, "cloud_unavailable");
    assert!(
        started.elapsed() < Duration::from_secs(3),
        "the image deadline was not applied"
    );
    assert_eq!(server.requests(), 1);
}
