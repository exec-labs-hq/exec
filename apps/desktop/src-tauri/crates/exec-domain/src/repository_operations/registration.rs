use super::*;

#[allow(clippy::too_many_arguments)]
pub(super) async fn register_path(
    operations: &Arc<dyn Operations>,
    operation_id: &str,
    store: Arc<Store>,
    user_id: String,
    path: PathBuf,
    origin: &'static str,
    remote_url: Option<String>,
    cancellation: OperationCancellation,
) -> Result<Repository, ServiceError> {
    let canonical = path
        .canonicalize()
        .map_err(|_| io_error("The repository folder is unavailable."))?;
    let canonical_string = canonical.to_string_lossy().into_owned();
    let lookup_store = store.clone();
    let lookup_user = user_id.clone();
    let lookup_path = canonical_string.clone();
    if let Some(existing) = tokio::task::spawn_blocking(move || {
        lookup_store.repository_by_path(&lookup_user, &lookup_path)
    })
    .await
    .map_err(|_| db_error())?
    .map_err(|_| db_error())?
    {
        prepare_file_control_files(canonical.clone()).await?;
        return Ok(existing);
    }

    // Probed before any mutation so compensation knows whether the `.git`
    // directory belongs to this operation or to the user.
    let was_repository =
        is_repository(operations, operation_id, &canonical, cancellation.clone()).await;
    let outcome = build_and_persist_repository(
        operations,
        operation_id,
        store,
        user_id,
        &canonical,
        canonical_string,
        origin,
        remote_url,
        cancellation,
        was_repository,
    )
    .await;
    if outcome.is_err() && !was_repository {
        // Cancelling or failing registration must leave the user's folder exactly
        // as it was. Only the repository metadata this operation created is
        // removed; repository files are never touched.
        if !cleanup_created_repository(&canonical).await {
            return Err(ServiceError::new(
                "cleanup_failed",
                "Opening the repository stopped, but Exec could not remove the Git repository it created. Your files were not changed.",
                false,
            )
            .with_action(
                crate::reliability::SuggestedActionKind::RevealPath,
                "Reveal folder",
            ));
        }
    }
    outcome
}

#[allow(clippy::too_many_arguments)]
pub(super) async fn build_and_persist_repository(
    operations: &Arc<dyn Operations>,
    operation_id: &str,
    store: Arc<Store>,
    user_id: String,
    canonical: &Path,
    canonical_string: String,
    origin: &'static str,
    remote_url: Option<String>,
    cancellation: OperationCancellation,
    was_repository: bool,
) -> Result<Repository, ServiceError> {
    let base_branch = ensure_repository(
        operations,
        operation_id,
        canonical,
        cancellation,
        was_repository,
    )
    .await
    .map_err(|failure| *failure.error)?;
    prepare_file_control_files(canonical.to_path_buf()).await?;
    let now = chrono::Utc::now().timestamp();
    let repository = Repository {
        id: uuid::Uuid::new_v4().to_string(),
        name: canonical
            .file_name()
            .and_then(|name| name.to_str())
            .filter(|name| !name.is_empty())
            .unwrap_or("Repository")
            .to_string(),
        path: canonical_string,
        base_branch,
        origin: origin.into(),
        remote_url,
        color: Some("orange".into()),
        avatar_url: None,
        created_at: now,
        updated_at: now,
    };
    let insert_store = store;
    let insert_user = user_id;
    let inserted = repository.clone();
    tokio::task::spawn_blocking(move || insert_store.insert_repository(&insert_user, &inserted))
        .await
        .map_err(|_| db_error())?
        .map_err(|_| db_error())?;
    Ok(repository)
}

async fn prepare_file_control_files(root: PathBuf) -> Result<(), ServiceError> {
    tokio::task::spawn_blocking(move || {
        crate::exec::file_channel::ensure_file_control_ignore_rule(&root)
    })
    .await
    .map_err(|_| ServiceError::internal())?
    .map(|_| ())
    .map_err(|_| io_error("Exec could not prepare the repository files."))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn registration_bootstrap_preserves_existing_exec_ignore_entries() {
        let root = std::env::temp_dir().join(format!("exec-registration-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(root.join(".exec")).unwrap();
        std::fs::write(root.join(".exec/.gitignore"), "user-owned/\n").unwrap();

        prepare_file_control_files(root.clone())
            .await
            .expect("registration bootstrap");

        assert_eq!(
            std::fs::read_to_string(root.join(".exec/.gitignore")).unwrap(),
            "user-owned/\nruns/\n"
        );
        std::fs::remove_dir_all(root).unwrap();
    }
}
