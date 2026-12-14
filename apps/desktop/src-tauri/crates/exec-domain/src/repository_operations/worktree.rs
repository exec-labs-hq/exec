use super::*;

pub async fn start_create_worktree(
    operations: Arc<dyn Operations>,
    visible_roots: VisibleRoots,
    repository_id: String,
    title: String,
    request_id: Option<String>,
    store: Arc<Store>,
    user_id: String,
) -> Result<OperationSnapshot, ServiceError> {
    let lookup_store = store.clone();
    let lookup_user = user_id.clone();
    let lookup_repository = repository_id.clone();
    let repository = tokio::task::spawn_blocking(move || {
        lookup_store.repository(&lookup_user, &lookup_repository)
    })
    .await
    .map_err(|_| db_error())?
    .map_err(|_| db_error())?
    .ok_or_else(|| safe_error("not_found", "The repository no longer exists.", false))?;
    let stable_id = match request_id.as_deref() {
        Some(request) => Some(super::worktree_request::stable_thread_id(
            &user_id, request,
        )?),
        None => None,
    };
    let thread_id = match &stable_id {
        Some(id) => id.clone(),
        None => loop {
            let candidate = gen_thread_id();
            let check_store = store.clone();
            let check_user = user_id.clone();
            let check_candidate = candidate.clone();
            let existing = tokio::task::spawn_blocking(move || {
                check_store.thread(&check_user, &check_candidate)
            })
            .await
            .map_err(|_| db_error())?
            .map_err(|_| db_error())?;
            if existing.is_none() {
                break candidate;
            }
        },
    };
    let branch = thread_id.clone();
    // A worktree is identified by its durable tag, not a temporary chat title.
    // This keeps both the visible row and the on-disk directory free of an
    // unhelpful "Untitled" placeholder.
    let thread_title = if title.trim().is_empty() {
        thread_id.chars().take(11).collect()
    } else {
        title.trim().to_string()
    };
    let reservation = match (&request_id, &stable_id) {
        (Some(request), Some(id)) => {
            match super::worktree_request::admit(
                operations.as_ref(),
                &store,
                &user_id,
                request,
                &repository.id,
                id,
                title.trim(),
            )
            .await?
            {
                super::worktree_request::Admission::Replay(snapshot) => return Ok(snapshot),
                super::worktree_request::Admission::Proceed(reservation) => Some(reservation),
            }
        }
        _ => None,
    };
    let repo = PathBuf::from(&repository.path);
    let worktree_path = crate::paths::allocate_worktree_path(
        &visible_roots,
        &repository.name,
        &repository.id,
        &thread_id,
    );
    if worktree_path.exists() {
        return Err(safe_error(
            "worktree_conflict",
            "Exec found an existing thread workspace at the selected location.",
            false,
        ));
    }
    let (snapshot, cancellation) = accept(
        operations.as_ref(),
        OperationKind::CreateWorktree,
        Some(worktree_path.to_string_lossy().into_owned()),
        "Creating thread workspace…",
    )?;
    if let Some(reservation) = &reservation {
        super::worktree_request::attach(reservation, &snapshot);
    }
    let id = snapshot.id.clone();
    let task_operations = operations.clone();
    let task_store = store;
    tokio::spawn(async move {
        let _reservation = reservation;
        let base = match resolve_worktree_base(
            &task_operations,
            &id,
            &repo,
            &repository.base_branch,
            cancellation.clone(),
        )
        .await
        {
            Ok(base) => base,
            Err(error) => {
                let state = if error.code == "cancelled" {
                    OperationState::Cancelled
                } else {
                    OperationState::Failed
                };
                finish_failure(task_operations.as_ref(), &id, state, error);
                return;
            }
        };
        if let Some(container) = worktree_path.parent() {
            if tokio::fs::create_dir_all(container).await.is_err() {
                finish_failure(
                    task_operations.as_ref(),
                    &id,
                    OperationState::Failed,
                    io_error("The thread workspace folder could not be created."),
                );
                return;
            }
        }
        let add = git_command(
            &task_operations,
            &id,
            Some(&repo),
            vec![
                "-c".into(),
                "checkout.workers=0".into(),
                "worktree".into(),
                "add".into(),
                "-b".into(),
                branch.clone().into(),
                worktree_path.as_os_str().to_owned(),
                base.into(),
            ],
            Some(cancellation.clone()),
            policy::WORKTREE,
            "create_worktree",
            "Creating thread workspace…",
        )
        .await;
        if let Err(failure) = add {
            finish_failure(
                task_operations.as_ref(),
                &id,
                process_terminal(&failure),
                *failure.error,
            );
            return;
        }
        let scaffold_path = worktree_path.clone();
        let scaffold =
            tokio::task::spawn_blocking(move || crate::exec::scaffold_repository(&scaffold_path))
                .await
                .map_err(|_| ServiceError::internal())
                .and_then(|result| result.map(|_| ()));
        if let Err(error) = scaffold {
            let worktree_cleaned = git_command(
                &task_operations,
                &id,
                Some(&repo),
                vec![
                    "worktree".into(),
                    "remove".into(),
                    "--force".into(),
                    worktree_path.as_os_str().to_owned(),
                ],
                None,
                policy::WORKTREE,
                "cleanup",
                "Cleaning incomplete workspace…",
            )
            .await
            .is_ok();
            let branch_cleaned = git_command(
                &task_operations,
                &id,
                Some(&repo),
                vec!["branch".into(), "-D".into(), branch.clone().into()],
                None,
                policy::WORKTREE,
                "cleanup",
                "Cleaning incomplete branch…",
            )
            .await
            .is_ok();
            let error = if worktree_cleaned && branch_cleaned {
                error
            } else {
                cleanup_warning(&worktree_path)
            };
            finish_failure(task_operations.as_ref(), &id, OperationState::Failed, error);
            return;
        }
        let now = chrono::Utc::now().timestamp();
        let thread = Thread {
            loop_info: None,
            id: thread_id,
            repository_id: Some(repository.id),
            kind: ThreadKind::Repository,
            title: thread_title,
            branch: branch.clone(),
            worktree_path: worktree_path.to_string_lossy().into_owned(),
            last_active: now,
            pinned: false,
            created_at: now,
            updated_at: now,
            state: "active".into(),
            archive_commit: None,
            archived_at: None,
        };
        let insert_store = task_store.clone();
        let insert_user = user_id.clone();
        let inserted = thread.clone();
        let insert = tokio::task::spawn_blocking(move || {
            insert_store.insert_thread(&insert_user, &inserted)
        })
        .await;
        if !matches!(insert, Ok(Ok(()))) {
            let worktree_cleaned = git_command(
                &task_operations,
                &id,
                Some(&repo),
                vec![
                    "worktree".into(),
                    "remove".into(),
                    "--force".into(),
                    worktree_path.as_os_str().to_owned(),
                ],
                None,
                policy::WORKTREE,
                "cleanup",
                "Cleaning incomplete workspace…",
            )
            .await
            .is_ok();
            let branch_cleaned = git_command(
                &task_operations,
                &id,
                Some(&repo),
                vec!["branch".into(), "-D".into(), branch.into()],
                None,
                policy::WORKTREE,
                "cleanup",
                "Cleaning incomplete branch…",
            )
            .await
            .is_ok();
            let error = if worktree_cleaned && branch_cleaned {
                db_error()
            } else {
                ServiceError::new(
                    "cleanup_failed",
                    "The workspace could not be saved, and cleanup was incomplete. Existing repository files were not changed; review the incomplete thread workspace before retrying.",
                    false,
                )
            };
            finish_failure(task_operations.as_ref(), &id, OperationState::Failed, error);
            return;
        }
        finish_success(
            task_operations.as_ref(),
            &id,
            &thread,
            "Thread workspace created.",
        );
    });
    Ok(snapshot)
}
