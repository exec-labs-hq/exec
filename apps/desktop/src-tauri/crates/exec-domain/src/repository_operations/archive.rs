use super::*;

pub(super) struct ArchiveOperation {
    pub(super) operations: Arc<dyn Operations>,
    pub(super) supervisor: Arc<dyn ArchiveSupervisor>,
    pub(super) events: Arc<dyn EventSink>,
    pub(super) store: Arc<Store>,
    pub(super) ptys: Arc<PtyManager>,
    pub(super) user_id: String,
    pub(super) thread: Thread,
    pub(super) repository: Repository,
    pub(super) repository_id: String,
    pub(super) archive_ref: String,
    pub(super) receipt_path: PathBuf,
    pub(super) operation_id: String,
    pub(super) cancellation: OperationCancellation,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ArchivedThreadResult {
    pub(super) thread_id: String,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ArchiveReceipt<'a> {
    pub(super) thread_id: &'a str,
    pub(super) repository_id: &'a str,
    pub(super) repository_name: &'a str,
    pub(super) branch: &'a str,
    pub(super) worktree_path: &'a str,
    pub(super) archive_ref: &'a str,
    pub(super) archive_commit: &'a str,
    pub(super) archived_at: i64,
}

pub(super) fn archive_ref(thread_id: &str) -> Result<String, ServiceError> {
    if thread_id.is_empty()
        || thread_id.contains('/')
        || thread_id.contains('\\')
        || thread_id == "."
        || thread_id == ".."
    {
        return Err(safe_error(
            "invalid_thread",
            "The thread workspace could not be archived.",
            false,
        ));
    }
    Ok(format!("refs/exec-archive-heads/{thread_id}"))
}

pub(super) async fn write_archive_receipt(
    path: &Path,
    receipt: &ArchiveReceipt<'_>,
) -> Result<(), ServiceError> {
    let path = path.to_owned();
    let json = serde_json::to_vec_pretty(receipt)
        .map_err(|_| io_error("The archive metadata could not be prepared."))?;
    tokio::task::spawn_blocking(move || {
        use std::io::Write;

        let parent = path
            .parent()
            .ok_or_else(|| std::io::Error::other("missing archive folder"))?;
        std::fs::create_dir_all(parent)?;
        let mut staged = tempfile::NamedTempFile::new_in(parent)?;
        staged.write_all(&json)?;
        staged.as_file().sync_all()?;
        staged.persist(&path).map_err(|error| error.error)?;
        #[cfg(unix)]
        std::fs::File::open(parent)?.sync_all()?;
        Ok::<(), std::io::Error>(())
    })
    .await
    .map_err(|_| io_error("The archive metadata could not be written."))?
    .map_err(|_| io_error("The archive metadata could not be saved."))
}

pub(super) async fn archive_commit(
    operations: &Arc<dyn Operations>,
    operation_id: &str,
    worktree: &Path,
    cancellation: OperationCancellation,
    thread_id: &str,
) -> Result<String, ProcessFailure> {
    let status = git_command(
        operations,
        operation_id,
        Some(worktree),
        vec!["status".into(), "--porcelain=v1".into()],
        Some(cancellation.clone()),
        policy::WORKTREE,
        "archive_status",
        "Checking workspace changes…",
    )
    .await?;
    if !status.stdout.trim().is_empty() {
        git_command(
            operations,
            operation_id,
            Some(worktree),
            vec!["add".into(), "-A".into()],
            Some(cancellation.clone()),
            policy::WORKTREE,
            "archive_snapshot",
            "Saving workspace changes…",
        )
        .await?;
        git_command(
            operations,
            operation_id,
            Some(worktree),
            vec![
                "-c".into(),
                "user.name=Exec".into(),
                "-c".into(),
                "user.email=exec@localhost".into(),
                "commit".into(),
                "--no-verify".into(),
                "-m".into(),
                format!("Archive thread {thread_id}").into(),
            ],
            Some(cancellation.clone()),
            policy::WORKTREE,
            "archive_snapshot",
            "Saving workspace changes…",
        )
        .await?;
    }
    let head = git_command(
        operations,
        operation_id,
        Some(worktree),
        vec!["rev-parse".into(), "--verify".into(), "HEAD".into()],
        Some(cancellation),
        policy::WORKTREE,
        "archive_snapshot",
        "Recording archive point…",
    )
    .await?;
    Ok(head.stdout.trim().to_string())
}

#[allow(clippy::too_many_arguments)]
pub async fn start_archive_worktree(
    operations: Arc<dyn Operations>,
    supervisor: Arc<dyn ArchiveSupervisor>,
    events: Arc<dyn EventSink>,
    private_roots: PrivateRoots,
    thread_id: String,
    store: Arc<Store>,
    user_id: String,
    ptys: Arc<PtyManager>,
) -> Result<OperationSnapshot, ServiceError> {
    let lookup_store = store.clone();
    let lookup_user = user_id.clone();
    let lookup_thread = thread_id.clone();
    let thread =
        tokio::task::spawn_blocking(move || lookup_store.thread(&lookup_user, &lookup_thread))
            .await
            .map_err(|_| db_error())?
            .map_err(|_| db_error())?
            .ok_or_else(|| safe_error("not_found", "The thread no longer exists.", false))?;
    if thread.kind != ThreadKind::Repository {
        return Err(safe_error(
            "not_found",
            "The thread no longer exists.",
            false,
        ));
    }
    let repository_id = thread.repository_id.clone().ok_or_else(db_error)?;
    let lookup_store = store.clone();
    let lookup_user = user_id.clone();
    let lookup_repository_id = repository_id.clone();
    let repository = tokio::task::spawn_blocking(move || {
        lookup_store.repository(&lookup_user, &lookup_repository_id)
    })
    .await
    .map_err(|_| db_error())?
    .map_err(|_| db_error())?
    .ok_or_else(|| safe_error("not_found", "The repository no longer exists.", false))?;
    let archive_ref = archive_ref(&thread.id)?;
    let receipt_path = crate::paths::allocate_archive_receipt_path(
        &private_roots,
        &repository.name,
        &repository.id,
        &thread.id,
    );
    let (snapshot, cancellation) = accept(
        operations.as_ref(),
        OperationKind::ArchiveWorktree,
        Some(thread.worktree_path.clone()),
        "Archiving thread workspace…",
    )?;
    let operation_id = snapshot.id.clone();
    tokio::spawn(archive_task::run(ArchiveOperation {
        operations,
        supervisor,
        events,
        store,
        ptys,
        user_id,
        thread,
        repository,
        repository_id,
        archive_ref,
        receipt_path,
        operation_id,
        cancellation,
    }));
    Ok(snapshot)
}
