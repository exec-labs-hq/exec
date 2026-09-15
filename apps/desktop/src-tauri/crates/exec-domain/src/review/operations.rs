//! Portable review admission operations called by authenticated adapters.

use super::*;

/// One immutable plan-review admission request.
pub struct PlanReviewStartRequest {
    pub operation_id: String,
    pub batch_id: String,
    pub organization_id: String,
    pub plan_id: String,
    pub slug: String,
    pub worktree_path: String,
    pub plan_revision_id: String,
    pub reviewers: Vec<ReviewerSelection>,
    pub user_id: String,
}

/// One immutable workspace-review admission request.
pub struct WorkspaceReviewStartRequest {
    pub operation_id: String,
    pub batch_id: String,
    pub thread_id: String,
    pub reviewers: Vec<ReviewerSelection>,
    pub secrets_acknowledged: bool,
    pub user_id: String,
}

/// Claim a plan review before background preparation and provider admission.
///
/// The request contains only caller-owned values. The plan root is resolved
/// from the registered, owned worktree before a durable admission is written.
pub async fn start_plan_review(
    coordinator: Arc<ReviewCoordinator>,
    request: PlanReviewStartRequest,
) -> Result<ReviewAdmissionAccepted, ServiceError> {
    if !bounded_id(&request.operation_id)
        || !bounded_id(&request.batch_id)
        || !bounded_id(&request.plan_id)
        || !bounded_id(&request.plan_revision_id)
    {
        return Err(invalid_request());
    }
    validate_reviewers(&request.reviewers)?;

    let root = exec::registered_plan_root(
        &request.slug,
        &request.reviewers[0].run_id,
        request.worktree_path,
        coordinator.store.clone(),
        request.user_id.clone(),
    )
    .await?;
    let hash = request_hash(
        &request.batch_id,
        &request.plan_revision_id,
        &request.reviewers,
    );
    match coordinator.store.claim_review_admission(
        &request.operation_id,
        &request.batch_id,
        &request.user_id,
        ReviewScope::Plan,
        &request.plan_id,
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
    let context = PlanRunContext {
        organization_id: request.organization_id,
        plan_id: request.plan_id,
        slug: request.slug,
        root,
        relative_path: String::new(),
        plan_revision_id: request.plan_revision_id,
        plan_digest: String::new(),
        user_id: request.user_id,
    };
    tokio::spawn(drive_plan_batch(
        coordinator,
        request.operation_id,
        request.batch_id,
        context,
        request.reviewers,
    ));
    Ok(accepted)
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
