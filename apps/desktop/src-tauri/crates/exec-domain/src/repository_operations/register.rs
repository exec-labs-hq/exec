use super::*;

pub async fn start_register_repository(
    operations: Arc<dyn Operations>,
    path: String,
    store: Arc<Store>,
    user_id: String,
) -> Result<OperationSnapshot, ServiceError> {
    let canonical = PathBuf::from(path)
        .canonicalize()
        .map_err(|_| io_error("The repository folder is unavailable."))?;
    let (snapshot, cancellation) = accept(
        operations.as_ref(),
        OperationKind::RegisterRepository,
        Some(canonical.to_string_lossy().into_owned()),
        "Opening repository…",
    )?;
    let id = snapshot.id.clone();
    let task_operations = operations.clone();
    let task_store = store;
    tokio::spawn(async move {
        match register_path(
            &task_operations,
            &id,
            task_store,
            user_id,
            canonical,
            "local",
            None,
            cancellation,
        )
        .await
        {
            Ok(repository) => finish_success(
                task_operations.as_ref(),
                &id,
                &repository,
                "Repository opened.",
            ),
            Err(error) => {
                let state = if error.code == "cancelled" {
                    OperationState::Cancelled
                } else if error.code.contains("timed_out") {
                    OperationState::TimedOut
                } else {
                    OperationState::Failed
                };
                finish_failure(task_operations.as_ref(), &id, state, error);
            }
        }
    });
    Ok(snapshot)
}
