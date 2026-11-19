//! Admission for both commands: the retained owner outlives a departed waiter and settles itself.
use std::sync::Arc;

use exec_domain::reliability::ServiceError;
use serde_json::Value;
use tokio::sync::oneshot;

use super::{bounded, copy::copy, paste::paste, port::JobPort};
use crate::studio::{
    authority, deadline::Deadline, file_job::FileJob, file_operations::Kind, host::errors,
    import_job::Point, state::StudioState,
};

async fn job(
    state: &Arc<StudioState>,
    project_id: String,
    client_id: String,
    deadline: Deadline,
) -> Result<Arc<FileJob>, ServiceError> {
    let (project, grant) =
        authority::project(state, &project_id, Some(&client_id), deadline).await?;
    let host_lease = state.host.owned_lease();
    let generation = project
        .generation
        .load(std::sync::atomic::Ordering::Acquire);
    let connection = state
        .host
        .current_connection(grant.local_epoch, generation)
        .ok_or_else(errors::unavailable)?;
    let operation =
        state
            .file_operations
            .start(project_id, Some(client_id), &grant, Kind::Clipboard, false)?;
    Ok(Arc::new(FileJob {
        state: state.clone(),
        project,
        operation,
        connection,
        deadline,
        _lease: host_lease,
    }))
}

/// The work runs on a retained task; the command only waits for it within the original deadline.
async fn settle<F, Fut>(
    state: &Arc<StudioState>,
    project_id: String,
    client_id: String,
    deadline: Deadline,
    work: F,
) -> Result<Value, ServiceError>
where
    F: FnOnce(JobPort) -> Fut + Send + 'static,
    Fut: std::future::Future<Output = Result<Value, ServiceError>> + Send + 'static,
{
    let job = job(state, project_id, client_id.clone(), deadline).await?;
    let operation = job.operation.clone();
    let registry = state.file_operations.clone();
    let (sender, receiver) = oneshot::channel();
    tauri::async_runtime::spawn(async move {
        let result = work(JobPort {
            job,
            client: client_id,
        })
        .await;
        operation.finish(result.clone());
        registry.discard(&operation.token);
        let _ = sender.send(result);
    });
    bounded(deadline, async {
        receiver.await.map_err(|_| errors::unavailable())?
    })
    .await
}

pub(crate) async fn run_copy(
    state: &Arc<StudioState>,
    deadline: Deadline,
    project_id: String,
    client_id: String,
    node_ids: Vec<String>,
) -> Result<Value, ServiceError> {
    settle(
        state,
        project_id,
        client_id,
        deadline,
        move |port| async move { copy(&port, deadline, &node_ids).await },
    )
    .await
}

pub(crate) async fn run_paste(
    state: &Arc<StudioState>,
    deadline: Deadline,
    project_id: String,
    client_id: String,
    state_vector: Option<String>,
    at: Option<Point>,
) -> Result<Value, ServiceError> {
    settle(
        state,
        project_id,
        client_id,
        deadline,
        move |port| async move { paste(&port, deadline, state_vector, at).await },
    )
    .await
}
