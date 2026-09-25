//! Portable review admission operations called by authenticated adapters.

use super::*;

/// One immutable workspace-review admission request.
pub struct WorkspaceReviewStartRequest {
    pub operation_id: String,
    pub batch_id: String,
    pub thread_id: String,
    pub reviewers: Vec<ReviewerSelection>,
    pub secrets_acknowledged: bool,
    pub user_id: String,
}

/// Claim a workspace review before capture or any provider session is started.
pub async fn start_workspace_review(
    coordinator: Arc<ReviewCoordinator>,
    request: WorkspaceReviewStartRequest,
) -> Result<ReviewAdmissionAccepted, ServiceError> {
    if !bounded_id(&request.operation_id)
        || !bounded_id(&request.batch_id)
        || !bounded_id(&request.thread_id)
    {
        return Err(invalid_request());
    }
    validate_reviewers(&request.reviewers)?;
    for reviewer in &request.reviewers {
        let approved = coordinator
            .store
            .has_review_consent(
                &request.user_id,
                &reviewer.harness_id,
                REVIEW_CONSENT_VERSION,
            )
            .map_err(|_| ServiceError::internal())?;
        if !approved {
            return Err(ServiceError::new(
                "review_consent_required",
                "Approve sharing this workspace's code with the selected provider first.",
                false,
            ));
        }
    }

    let store = coordinator.store.clone();
    let user_id = request.user_id.clone();
    let thread_id = request.thread_id.clone();
    let (worktree_path, repository_id, base_branch) = tokio::task::spawn_blocking(move || {
        let thread = store
            .thread(&user_id, &thread_id)
            .map_err(|_| ServiceError::internal())?
            .ok_or_else(invalid_request)?;
        let repository_id = thread.repository_id.clone().ok_or_else(invalid_request)?;
        let repository = store
            .repository(&user_id, &repository_id)
            .map_err(|_| ServiceError::internal())?
            .ok_or_else(invalid_request)?;
        if thread.state != "active" || !Path::new(&thread.worktree_path).is_dir() {
            return Err(invalid_request());
        }
        Ok::<_, ServiceError>((
            PathBuf::from(thread.worktree_path),
            repository_id,
            repository.base_branch,
        ))
    })
    .await
    .map_err(|_| ServiceError::internal())??;

    let hash = request_hash(
        &request.batch_id,
        &worktree_path.to_string_lossy(),
        &request.reviewers,
    );
    match coordinator.store.claim_review_admission(
        &request.operation_id,
        &request.batch_id,
        &request.user_id,
        ReviewScope::Workspace,
        &request.thread_id,
        &hash,
    ) {
        Ok(AdmissionClaim::Claimed) => {}
        Ok(AdmissionClaim::Replay(_)) => {
            return Ok(ReviewAdmissionAccepted {
                operation_id: request.operation_id,
            });
        }
        Ok(AdmissionClaim::Conflict) => return Err(invalid_request()),
        Err(_) => return Err(ServiceError::internal()),
    }

    let accepted = ReviewAdmissionAccepted {
        operation_id: request.operation_id.clone(),
    };
    tokio::spawn(drive_workspace_batch(
        coordinator,
        request.operation_id,
        WorkspaceAdmissionRequest {
            batch_id: request.batch_id,
            thread_id: request.thread_id,
            user_id: request.user_id,
            worktree_path,
            repository_id,
            base_branch,
            reviewers: request.reviewers,
            secrets_acknowledged: request.secrets_acknowledged,
        },
    ));
    Ok(accepted)
}
