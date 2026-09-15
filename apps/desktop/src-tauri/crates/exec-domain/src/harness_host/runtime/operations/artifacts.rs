//! artifacts operation bodies.

use super::super::*;

pub async fn harness_artifact_read_range(
    runtime: Arc<HarnessHostRuntime>,
    user_id: String,
    artifact_id: String,
    offset: u64,
    length: u64,
) -> Result<HarnessArtifactRange, ServiceError> {
    let runtime = runtime.clone();
    tokio::task::spawn_blocking(move || {
        runtime
            .ensure_artifact_recovery()
            .map_err(|_| local_output_read_error())?;
        let identity = runtime
            .store
            .artifact_for_range_read(&user_id, &artifact_id)
            .map_err(|_| local_output_read_error())?
            .ok_or_else(local_output_read_error)?;
        let bytes = runtime
            .artifacts
            .read_owned_range(
                &identity.conversation_id,
                &identity.storage_path,
                offset,
                length,
            )
            .map_err(|_| local_output_read_error())?;
        Ok(HarnessArtifactRange {
            artifact_id,
            offset,
            byte_count: bytes.len() as u64,
            total_bytes: identity.byte_count,
            data_base64: base64::engine::general_purpose::STANDARD.encode(bytes),
        })
    })
    .await
    .map_err(|_| local_output_read_error())?
}

pub async fn harness_artifact_export_copy(
    runtime: Arc<HarnessHostRuntime>,
    user_id: String,
    artifact_id: String,
    destination: PathBuf,
) -> Result<(), ServiceError> {
    let runtime = runtime.clone();
    tokio::task::spawn_blocking(move || {
        runtime
            .ensure_artifact_recovery()
            .map_err(|_| local_output_read_error())?;
        let identity = runtime
            .store
            .artifact_for_range_read(&user_id, &artifact_id)
            .map_err(|_| local_output_read_error())?
            .ok_or_else(local_output_read_error)?;
        runtime
            .artifacts
            .export_owned_copy(
                &identity.conversation_id,
                &identity.storage_path,
                &destination,
            )
            .map_err(|_| local_output_read_error())?;
        Ok(())
    })
    .await
    .map_err(|_| local_output_read_error())?
}

pub async fn harness_artifact_local_path(
    runtime: Arc<HarnessHostRuntime>,
    user_id: String,
    artifact_id: String,
) -> Result<PathBuf, ServiceError> {
    let runtime = runtime.clone();
    tokio::task::spawn_blocking(move || {
        runtime
            .ensure_artifact_recovery()
            .map_err(|_| local_output_read_error())?;
        let identity = runtime
            .store
            .artifact_for_range_read(&user_id, &artifact_id)
            .map_err(|_| local_output_read_error())?
            .ok_or_else(local_output_read_error)?;
        runtime
            .artifacts
            .owned_local_path(&identity.conversation_id, &identity.storage_path)
            .map_err(|_| local_output_read_error())
    })
    .await
    .map_err(|_| local_output_read_error())?
}
