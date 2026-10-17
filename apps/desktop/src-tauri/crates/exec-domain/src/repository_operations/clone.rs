use super::*;

pub async fn start_clone(
    operations: Arc<dyn Operations>,
    url: String,
    location: String,
    store: Arc<Store>,
    user_id: String,
) -> Result<OperationSnapshot, ServiceError> {
    let name = repository_name(&url)?;
    let parent = PathBuf::from(location)
        .canonicalize()
        .map_err(|_| io_error("The clone location is unavailable."))?;
    if !parent.is_dir() {
        return Err(io_error("The clone location is not a folder."));
    }
    let target = parent.join(name);
    if target.exists() {
        return Err(safe_error(
            "conflict",
            "A folder with this repository name already exists here.",
            false,
        ));
    }
    let (snapshot, cancellation) = accept(
        operations.as_ref(),
        OperationKind::CloneRepository,
        Some(target.to_string_lossy().into_owned()),
        "Starting repository clone…",
    )?;
    let id = snapshot.id.clone();
    let task_operations = operations.clone();
    let task_store = store;
    tokio::spawn(async move {
        let clone = git_command(
            &task_operations,
            &id,
            None,
            vec![
                "clone".into(),
                "--progress".into(),
                "--".into(),
                url.clone().into(),
                target.as_os_str().to_owned(),
            ],
            Some(cancellation.clone()),
            policy::GIT_CLONE,
            "clone",
            "Cloning repository…",
        )
        .await;
        if let Err(failure) = clone {
            let state = process_terminal(&failure);
            let cleaned = cleanup_owned(&target, policy::GIT_CLONE.cleanup_timeout).await;
            let error = if cleaned {
                *failure.error
            } else {
                cleanup_warning(&target)
            };
            finish_failure(task_operations.as_ref(), &id, state, error);
            return;
        }
        match register_path(
            &task_operations,
            &id,
            task_store,
            user_id,
            target.clone(),
            "github",
            Some(url),
            cancellation,
        )
        .await
        {
            Ok(repository) => finish_success(
                task_operations.as_ref(),
                &id,
                &repository,
                "Repository cloned.",
            ),
            Err(error) => {
                let state = if error.code == "cancelled" {
                    OperationState::Cancelled
                } else {
                    OperationState::Failed
                };
                let cleaned = cleanup_owned(&target, policy::GIT_CLONE.cleanup_timeout).await;
                finish_failure(
                    task_operations.as_ref(),
                    &id,
                    state,
                    if cleaned {
                        error
                    } else {
                        cleanup_warning(&target)
                    },
                );
            }
        }
    });
    Ok(snapshot)
}
