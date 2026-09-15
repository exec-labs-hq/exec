use super::*;

pub(super) fn safe_error(code: &str, message: &str, retryable: bool) -> ServiceError {
    ServiceError::new(code, message, retryable)
}

pub(super) fn db_error() -> ServiceError {
    safe_error(
        "unavailable",
        "The local repository database is unavailable.",
        true,
    )
}

pub(super) fn io_error(message: &str) -> ServiceError {
    safe_error("io_failed", message, true)
}

pub(super) async fn cleanup_owned(path: &Path, timeout: std::time::Duration) -> bool {
    match tokio::time::timeout(timeout, tokio::fs::remove_dir_all(path)).await {
        Ok(Ok(())) => true,
        Ok(Err(error)) => error.kind() == std::io::ErrorKind::NotFound,
        Err(_) => false,
    }
}

pub(super) fn cleanup_warning(_path: &Path) -> ServiceError {
    ServiceError::new(
        "io_failed",
        "The operation stopped, but Exec could not remove the incomplete folder.",
        false,
    )
    .with_action(
        crate::reliability::SuggestedActionKind::RevealPath,
        "Reveal folder",
    )
}

pub(super) fn progress_callback(
    operations: Arc<dyn Operations>,
    operation_id: String,
    phase: &'static str,
    message: &'static str,
) -> process::ProgressCallback {
    Arc::new(move |_| {
        let _ = operations.progress(&operation_id, phase, message);
    })
}
pub(super) fn process_terminal(failure: &ProcessFailure) -> OperationState {
    match failure.kind {
        ProcessFailureKind::Cancelled => OperationState::Cancelled,
        ProcessFailureKind::InactivityTimeout | ProcessFailureKind::HardTimeout => {
            OperationState::TimedOut
        }
        _ => OperationState::Failed,
    }
}

pub(super) fn finish_success<T: serde::Serialize>(
    operations: &dyn Operations,
    id: &str,
    value: &T,
    message: &str,
) {
    let result = serde_json::to_value(value).ok();
    operations.finish(
        id,
        OperationState::Succeeded,
        "complete",
        message.to_string(),
        None,
        result,
    );
}

pub(super) fn finish_failure(
    operations: &dyn Operations,
    id: &str,
    state: OperationState,
    error: ServiceError,
) {
    let phase = match state {
        OperationState::Cancelled => "cancelled",
        OperationState::TimedOut => "timed_out",
        _ => "failed",
    };
    let message = error.message.clone();
    operations.finish(id, state, phase, message, Some(error), None);
}

pub(super) fn accept(
    operations: &dyn Operations,
    kind: OperationKind,
    target: Option<String>,
    message: &str,
) -> Result<(OperationSnapshot, OperationCancellation), ServiceError> {
    let started = operations.start(kind, target, message)?;
    Ok((started.snapshot, started.cancellation))
}
