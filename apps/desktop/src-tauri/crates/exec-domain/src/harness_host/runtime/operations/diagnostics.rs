//! diagnostics operation bodies.

use super::super::*;

pub async fn harness_transcript_integrity(
    runtime: Arc<HarnessHostRuntime>,
    _user_id: String,
) -> Result<HarnessTranscriptDiagnostics, ServiceError> {
    let store = runtime.store.clone();
    let artifacts = runtime.artifacts.clone();
    let counters = runtime.diagnostics.clone();
    let integrity = tokio::task::spawn_blocking(move || {
        store.transcript_integrity_report(&artifacts, chrono::Utc::now().timestamp())
    })
    .await
    .map_err(|_| {
        ServiceError::new(
            "transcript_integrity_unavailable",
            "Exec could not inspect local conversation integrity.",
            true,
        )
    })?
    .map_err(|_| {
        ServiceError::new(
            "transcript_integrity_unavailable",
            "Exec could not inspect local conversation integrity.",
            true,
        )
    })?;
    Ok(HarnessTranscriptDiagnostics {
        integrity,
        runtime: counters.snapshot(),
    })
}
