use super::*;

fn commercial(code: &str, retryable: bool) -> JudgeError {
    map_service_error(ServiceError::new(code, "", retryable), false)
}

#[test]
fn service_errors_use_stable_judge_categories() {
    assert_eq!(commercial("signed_out", false), JudgeError::SignedOut);
    assert_eq!(commercial("rate_limited", true), JudgeError::RateLimited);
    assert_eq!(
        commercial("idempotency_in_progress", true),
        JudgeError::Unavailable,
        "an attempt still running is retried later, never treated as a failure"
    );
    assert_eq!(
        commercial("idempotency_key_reuse", false),
        JudgeError::Invalid("idempotency_key_reuse".into())
    );
    // Whatever the retryable flag says, an unknown outcome is never retried.
    for retryable in [false, true] {
        assert_eq!(
            commercial("idempotency_outcome_unknown", retryable),
            JudgeError::Invalid("idempotency_outcome_unknown".into())
        );
    }
    assert_eq!(
        commercial("invalid_request", false),
        JudgeError::Invalid("invalid_request".into())
    );
}

#[test]
fn commercial_permanent_inference_unavailable_fails_visibly_and_only_retryable_parks() {
    assert_eq!(
        commercial("inference_unavailable", false),
        JudgeError::Invalid("inference_unavailable".into()),
        "a permanent gateway failure must not silently park every curation job forever"
    );
    assert_eq!(
        commercial("inference_unavailable", true),
        JudgeError::Unavailable
    );
}

#[test]
fn oss_inference_unavailable_always_parks_curation() {
    for retryable in [false, true] {
        let error = ServiceError::new("inference_unavailable", "OpenRouter missing", retryable);
        assert_eq!(map_service_error(error, true), JudgeError::Unavailable);
    }
}
