//! Bounded locking, request errors, authorization, and input validation.

use super::*;
use crate::harness_host::protocol::{HarnessFailure, HarnessFailureCode};

pub(crate) fn acquire_until<T>(
    gate: &Mutex<T>,
    bound: Duration,
) -> Option<std::sync::MutexGuard<'_, T>> {
    let deadline = Instant::now() + bound;
    loop {
        match gate.try_lock() {
            Ok(guard) => return Some(guard),
            // A poisoned gate cannot be waited out; report it as unavailable.
            Err(std::sync::TryLockError::Poisoned(_)) => return None,
            Err(std::sync::TryLockError::WouldBlock) => {
                if Instant::now() >= deadline {
                    return None;
                }
                std::thread::sleep(Duration::from_millis(25));
            }
        }
    }
}

/// A continuation that cannot be delivered: expired, already used, belonging to
/// another account, or aimed at a different agent than the one being sent to.
///
/// One message for all four on purpose. Which of them happened is a fact about
/// somebody's tickets, and none of the four is actionable in a different way.
pub(crate) fn continuation_unavailable() -> ServiceError {
    ServiceError::new(
        "continuation_unavailable",
        "This session could not be continued. Try again.",
        false,
    )
}

/// A request whose outcome is unknown, as opposed to one the host answered.
///
/// The distinction is load-bearing: after a timeout the work may still be
/// running, so the caller must not claim it was cancelled, and any native
/// resource it creates afterwards has to be reclaimed.
pub const HARNESS_TIMEOUT_CODE: &str = "harness_request_timeout";

/// The Host refused a session because it already holds its maximum. Nothing was
/// created, so the same request is safe to repeat once a session closes.
pub const HARNESS_CAPACITY_CODE: &str = "harness_capacity_exhausted";

pub(crate) fn service_error(error: RequestError) -> ServiceError {
    let code = match &error {
        RequestError::Failed(HarnessFailure {
            code: HarnessFailureCode::CapacityExhausted,
            message,
            ..
        }) => {
            let lower = message.to_ascii_lowercase();
            if lower.contains("rate") || lower.contains("429") || lower.contains("overloaded") {
                "rate_limited"
            } else {
                HARNESS_CAPACITY_CODE
            }
        }
        RequestError::Failed(HarnessFailure {
            code: HarnessFailureCode::NeedsSignIn,
            message,
            ..
        }) => {
            let lower = message.to_ascii_lowercase();
            if lower.contains("subscription")
                || lower.contains("plan does not include")
                || lower.contains("credit balance")
                || lower.contains("insufficient")
                || lower.contains("billing")
            {
                "subscription_required"
            } else {
                "needs_sign_in"
            }
        }
        RequestError::Failed(HarnessFailure {
            code: HarnessFailureCode::UnsupportedCapability,
            message,
            ..
        }) => {
            let lower = message.to_ascii_lowercase();
            if lower.contains("effort") {
                "invalid_effort"
            } else if lower.contains("model") {
                "model_unavailable"
            } else {
                "unsupported_capability"
            }
        }
        RequestError::Failed(HarnessFailure {
            code: HarnessFailureCode::NotInstalled,
            ..
        }) => "not_installed",
        RequestError::Failed(HarnessFailure {
            code: HarnessFailureCode::InvalidRequest,
            ..
        }) => "invalid_request",
        RequestError::Failed(HarnessFailure {
            code: HarnessFailureCode::UnknownSession,
            ..
        }) => "unknown_session",
        RequestError::TimedOut => HARNESS_TIMEOUT_CODE,
        _ => "harness_request_failed",
    };
    ServiceError::new(code, error.user_message(), error.retryable())
}

/// Release a native session whose creation outcome we never learned.
///
/// A create or resume that times out may still succeed inside the host moments
/// later. Without this the vendor process stays bound to a conversation the
/// desktop has already marked failed, holding a worktree open for a session no
/// one will ever use. Best effort by design: if the host is gone its sessions
/// went with it, and local cleanup is all that remains.
pub(crate) async fn reclaim_unacknowledged_session(
    runtime: &Arc<HarnessHostRuntime>,
    user_id: &str,
    conversation_id: &str,
    error: &ServiceError,
) {
    if error.code != HARNESS_TIMEOUT_CODE {
        return;
    }
    let _ = runtime
        .request_if_running(
            user_id,
            HarnessRequest::SessionCloseRequest(SessionCloseRequest {
                op: "session.close".into(),
                session_id: conversation_id.to_owned(),
            }),
        )
        .await;
    runtime.forget_session(conversation_id);
}

pub(crate) fn local_output_read_error() -> ServiceError {
    ServiceError::new(
        "local_output_unavailable",
        "This local output is not available.",
        false,
    )
}

/// Bound a vendor-native effort value without interpreting it.
///
/// Exec never enumerates the rungs - a vendor adds one between releases and an
/// allowlist here would reject a setting the model genuinely offers. What this
/// boundary owes is the same thing it owes every other opaque identifier: it is
/// present, it is not empty, and it cannot be unbounded.
pub(crate) fn validate_effort(effort: Option<&str>) -> Result<(), ServiceError> {
    if effort.is_some_and(|value| value.is_empty() || value.len() > 64) {
        return Err(ServiceError::new(
            "invalid_effort",
            "Choose an effort offered by the selected model.",
            false,
        ));
    }
    Ok(())
}

pub(crate) fn validate_harness_selection(
    harness_id: &str,
    model_id: Option<&str>,
) -> Result<(), ServiceError> {
    if harness_id.is_empty() || harness_id.len() > 128 {
        return Err(ServiceError::new(
            "invalid_harness",
            "Choose an available coding agent.",
            false,
        ));
    }
    if model_id.is_some_and(|model| model.is_empty() || model.len() > 256) {
        return Err(ServiceError::new(
            "invalid_model",
            "Choose a model offered by the coding agent.",
            false,
        ));
    }
    Ok(())
}
