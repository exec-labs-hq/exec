use crate::reliability::{ServiceError, SuggestedActionKind};

/// Convert the API's JSON error envelope into the shared desktop contract.
///
/// Only the server's reviewed code and message are carried across. A response
/// that is not a recognized envelope becomes generic copy rather than leaking
/// arbitrary body text into the UI.
pub(super) fn server_error(status: reqwest::StatusCode, body: &[u8]) -> ServiceError {
    #[derive(serde::Deserialize)]
    struct Envelope {
        error: EnvelopeError,
    }
    #[derive(serde::Deserialize)]
    struct EnvelopeError {
        code: String,
        message: String,
        #[serde(default)]
        request_id: String,
        #[serde(default)]
        retryable: bool,
    }
    if let Ok(envelope) = serde_json::from_slice::<Envelope>(body) {
        if !envelope.error.code.is_empty() && !envelope.error.message.is_empty() {
            let mut error = ServiceError::new(
                envelope.error.code,
                envelope.error.message,
                envelope.error.retryable || status.as_u16() >= 500,
            );
            if !envelope.error.request_id.is_empty() {
                error = error.with_request_id(envelope.error.request_id);
            }
            if error.retryable {
                error = error.with_action(SuggestedActionKind::Retry, "Try again");
            }
            return error;
        }
    }
    if status == reqwest::StatusCode::UNAUTHORIZED {
        return ServiceError::new("signed_out", "Sign in to continue.", false);
    }
    if status.as_u16() >= 500 {
        return cloud_unavailable();
    }
    ServiceError::new(
        "cloud_request_failed",
        "Couldn't complete that workspace action.",
        false,
    )
}

pub(super) fn cloud_unavailable() -> ServiceError {
    ServiceError::new(
        "cloud_unavailable",
        "Couldn't load your workspace. Try again.",
        true,
    )
    .with_action(SuggestedActionKind::Retry, "Try again")
}
