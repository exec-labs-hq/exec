use crate::reliability::ServiceError;

pub fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

pub fn refusal_error(reason: crate::store::orchestration::AdmissionRefusal) -> ServiceError {
    use crate::store::orchestration::AdmissionRefusal::*;
    let (message, retryable) = match reason {
        RunRequiresRepository => ("Open a repository to delegate this work.", false),
        DelegationDisabled => (
            "Delegation is turned off. Turn it on in Agent settings.",
            false,
        ),
        WorkerLimit => ("You have reached the maximum number of workers.", true),
        MutationLimit => (
            "Another worker is already changing files. Wait for it to finish.",
            true,
        ),
        WriteLeaseHeld => (
            "Another worker is already changing files in this worktree.",
            true,
        ),
        ParentClosed => (
            "This Loop Run has finished, so it cannot start more work.",
            false,
        ),
    };
    ServiceError::new(reason.code(), message, retryable)
}

/// A pre-start failure never claims the worker mutated anything. It maps a
/// connection or availability error to a finite code the renderer explains.
pub fn pre_start_failure_code(error: &ServiceError) -> &'static str {
    match error.code.as_str() {
        "not_installed" | "needs_sign_in" | "incompatible_version" => "agent_unavailable",
        code if code.contains("rate") => "rate_limited",
        _ => "start_failed",
    }
}

pub fn worker_unavailable() -> ServiceError {
    ServiceError::new("worker_unavailable", "That worker is unavailable.", false)
}

/// Run a store call on the blocking pool. A store error is already a sentence
/// written for a person, so it is surfaced as-is under a stable code.
pub async fn blocking<T, F>(work: F) -> Result<T, ServiceError>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, String> + Send + 'static,
{
    match tokio::task::spawn_blocking(work).await {
        Ok(Ok(value)) => Ok(value),
        Ok(Err(message)) => Err(ServiceError::new(
            "orchestration_unavailable",
            &message,
            false,
        )),
        Err(_) => Err(ServiceError::internal()),
    }
}
