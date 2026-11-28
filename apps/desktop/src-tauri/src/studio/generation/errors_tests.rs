#![allow(clippy::unwrap_used, clippy::expect_used)]
//! Provider failure mapping, one table row per code (contracts 13.9).
use exec_domain::reliability::{ServiceError, SuggestedActionKind};

use super::errors::{audio_post_failure, post_failure, transcribe_post_failure};

const FORBIDDEN: [&str; 6] = [
    "sidecar",
    "local service",
    "handshake",
    "transport",
    "rejected",
    "bridge",
];
const DETAIL: &str = "upstream-model-x exploded: key sk-123";

fn server(code: &str, retryable: bool) -> ServiceError {
    let mut error = ServiceError::new(code, DETAIL, retryable).with_request_id("req_1");
    if retryable {
        error = error.with_action(SuggestedActionKind::Retry, "Try again");
    }
    error
}

fn assert_safe(error: &ServiceError) {
    let copy = error.message.to_lowercase();
    assert!(
        !copy.contains("sk-") && !copy.contains("upstream"),
        "{copy}"
    );
    assert!(FORBIDDEN.iter().all(|word| !copy.contains(word)), "{copy}");
    assert!(!copy.contains('\u{2014}'));
    assert!(error.request_id.is_none() && error.operation_id.is_none());
}

#[test]
fn each_api_code_keeps_its_code_with_fixed_safe_copy_and_the_right_retryable() {
    let table = [
        (
            "invalid_request",
            "That image request isn't valid. Change it and try again.",
            false,
        ),
        (
            "model_not_allowed",
            "That image model isn't available to you. Choose another model.",
            false,
        ),
        (
            "budget_exceeded",
            "Your image budget is used up for now.",
            false,
        ),
        (
            "concurrency_limited",
            "Too many images are being made right now. Try again in a moment.",
            true,
        ),
        (
            "provider_unavailable",
            "The image service is busy. Try again in a moment.",
            true,
        ),
        (
            "provider_rejected",
            "The image service couldn't make that image. Change your prompt and try again.",
            false,
        ),
    ];
    for (code, copy, retryable) in table {
        // The server's own retryable flag must not decide it, in either direction.
        for server_flag in [false, true] {
            let mapped = post_failure(server(code, server_flag), true);
            assert_eq!(mapped.code, code);
            assert_eq!(mapped.message, copy, "{code}");
            assert_eq!(mapped.retryable, retryable, "{code}");
            assert_safe(&mapped);
        }
    }
}

#[test]
fn an_unknown_outcome_says_to_check_the_canvas_and_is_never_retryable() {
    for code in [
        "timeout",
        "cloud_unavailable",
        "cloud_response_invalid",
        "cloud_response_too_large",
        "cloud_request_failed",
        "internal",
        "some_new_server_code",
    ] {
        let mapped = post_failure(server(code, true), true);
        assert_eq!(mapped.code, "idempotency_outcome_unknown", "{code}");
        assert_eq!(mapped.message, "Check the canvas before trying again.");
        assert!(
            !mapped.retryable && mapped.suggested_action.is_none(),
            "{code}"
        );
        assert_safe(&mapped);
    }
}

#[test]
fn a_failure_before_dispatch_is_unchanged_because_nothing_was_sent() {
    for code in [
        "unavailable",
        "signed_out",
        "account_changed",
        "timeout",
        "cloud_unavailable",
    ] {
        let error = ServiceError::new(code, "kept", true);
        let mapped = post_failure(error.clone(), false);
        assert_eq!(
            (mapped.code, mapped.message, mapped.retryable),
            (error.code, error.message, true)
        );
    }
}

#[test]
fn audio_and_transcription_failures_are_kind_aware_and_never_mention_image_or_canvas() {
    for code in [
        "invalid_request",
        "model_not_allowed",
        "budget_exceeded",
        "concurrency_limited",
        "provider_unavailable",
        "provider_rejected",
        "timeout",
        "cloud_unavailable",
    ] {
        for mapped in [
            audio_post_failure(server(code, true), true),
            transcribe_post_failure(server(code, true), true),
        ] {
            assert_safe(&mapped);
            let lower = mapped.message.to_lowercase();
            assert!(!lower.contains("image"), "{lower}");
            assert!(!lower.contains("canvas"), "{lower}");
        }
    }
    assert_eq!(
        audio_post_failure(server("timeout", true), true).message,
        "Check the timeline before trying again."
    );
    assert_eq!(
        transcribe_post_failure(server("timeout", true), true).message,
        "Check your captions before trying again."
    );
}

#[test]
fn refusal_uses_actionable_copy_without_provider_details_or_automatic_retry() {
    let refused = || server("media_generation_unavailable", true);
    for mapped in [
        post_failure(refused(), true),
        audio_post_failure(refused(), true),
        transcribe_post_failure(refused(), true),
    ] {
        assert_eq!(mapped.code, "media_generation_unavailable");
        assert_eq!(
            mapped.message,
            "Media generation is unavailable right now. Try again later."
        );
        assert!(!mapped.retryable && mapped.suggested_action.is_none());
        assert_safe(&mapped);
    }
}
