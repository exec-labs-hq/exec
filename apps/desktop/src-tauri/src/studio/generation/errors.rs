//! Failure mapping for the one paid POST (contracts 13.9, provider error mapping). Known API
//! codes get fixed user-safe copy and never the server's text; any other failure after the
//! request was dispatched is an unknown outcome that must never be retried automatically.

use exec_domain::reliability::ServiceError;

const UNKNOWN_OUTCOME: &str = "idempotency_outcome_unknown";
const MEDIA_UNAVAILABLE: (&str, &str, bool) = (
    "media_generation_unavailable",
    "Media generation is unavailable right now. Try again later.",
    false,
);

/// `(code, copy, retryable)` for each code the API reports before any image is made.
const API_CODES: [(&str, &str, bool); 7] = [
    MEDIA_UNAVAILABLE,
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

/// `dispatched` is true once the request passed its last fence and was sent.
pub(super) fn post_failure(error: ServiceError, dispatched: bool) -> ServiceError {
    if let Some((code, copy, retryable)) = API_CODES.iter().find(|row| row.0 == error.code) {
        return ServiceError::new(*code, *copy, *retryable);
    }
    if !dispatched {
        return error;
    }
    ServiceError::new(
        UNKNOWN_OUTCOME,
        "Check the canvas before trying again.",
        false,
    )
}

const AUDIO_API_CODES: [(&str, &str, bool); 10] = [
    MEDIA_UNAVAILABLE,
    (
        "invalid_request",
        "That audio request isn't valid. Change it and try again.",
        false,
    ),
    (
        "model_not_allowed",
        "That audio model isn't available to you. Choose another model.",
        false,
    ),
    (
        "budget_exceeded",
        "Your generation budget is used up for now.",
        false,
    ),
    (
        "concurrency_limited",
        "Too many generations are running right now. Try again in a moment.",
        true,
    ),
    (
        "provider_unavailable",
        "The audio service is busy. Try again in a moment.",
        true,
    ),
    (
        "provider_rejected",
        "The audio service couldn't make that audio. Change your prompt and try again.",
        false,
    ),
    (
        "already_settled",
        "This audio was already created. Try again to make a new one.",
        false,
    ),
    (
        "audio_too_large",
        "Generated audio exceeds the 32 MB maximum limit.",
        false,
    ),
    (
        "invalid_audio_response",
        "The audio service returned an unreadable file. Try again.",
        false,
    ),
];

pub(super) fn audio_post_failure(error: ServiceError, dispatched: bool) -> ServiceError {
    if let Some((code, copy, retryable)) = AUDIO_API_CODES.iter().find(|row| row.0 == error.code) {
        return ServiceError::new(*code, *copy, *retryable);
    }
    if !dispatched {
        return error;
    }
    ServiceError::new(
        UNKNOWN_OUTCOME,
        "Check the timeline before trying again.",
        false,
    )
}

const TRANSCRIBE_API_CODES: [(&str, &str, bool); 7] = [
    MEDIA_UNAVAILABLE,
    (
        "invalid_request",
        "That transcription request isn't valid. Change it and try again.",
        false,
    ),
    (
        "model_not_allowed",
        "That transcription model isn't available to you. Choose another model.",
        false,
    ),
    (
        "budget_exceeded",
        "Your generation budget is used up for now.",
        false,
    ),
    (
        "concurrency_limited",
        "Too many generations are running right now. Try again in a moment.",
        true,
    ),
    (
        "provider_unavailable",
        "The transcription service is busy. Try again in a moment.",
        true,
    ),
    (
        "provider_rejected",
        "The transcription service couldn't transcribe that audio. Try another clip or model.",
        false,
    ),
];

pub(super) fn transcribe_post_failure(error: ServiceError, dispatched: bool) -> ServiceError {
    if let Some((code, copy, retryable)) =
        TRANSCRIBE_API_CODES.iter().find(|row| row.0 == error.code)
    {
        return ServiceError::new(*code, *copy, *retryable);
    }
    if !dispatched {
        return error;
    }
    ServiceError::new(
        UNKNOWN_OUTCOME,
        "Check your captions before trying again.",
        false,
    )
}
