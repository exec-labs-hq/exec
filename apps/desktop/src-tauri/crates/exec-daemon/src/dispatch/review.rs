//! Portable review lifecycle operations.
//!
//! The review coordinator already owns durable admission, capture, reviewer
//! sessions, and recovery. This adapter supplies the authenticated user from
//! the connection only; request payloads never select an account.

use exec_domain::orchestration::skills::publish_review_skill;
use exec_domain::reliability::ServiceError;
use exec_domain::review::{
    self, PlanReviewStartRequest, ReviewerSelection, WorkspaceReviewStartRequest,
};
use serde::Deserialize;

use super::support::{decode, to_json, unsupported};
use crate::dispatch::RequestContext;
use crate::services::Services;

pub(super) fn supports(name: &str) -> bool {
    matches!(
        name,
        "review_consented_providers"
            | "review_current_tree"
            | "review_prepare_worktree"
            | "review_grant_provider_consent"
            | "review_list_workspace_batches"
            | "review_operation_status"
            | "review_reconcile"
            | "review_revoke_provider_consent"
            | "review_secret_shaped_paths"
            | "review_start_plan_batch"
            | "review_start_workspace_batch"
            | "review_stop_batch"
            | "review_stop_run"
            | "review_workspace_comments"
            | "review_workspace_finding_view"
    )
}

pub(super) fn dispatch(
    services: &Services,
    context: &RequestContext,
    name: &str,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    let user_id = context.principal.user_id.clone();
    let coordinator = services.review.clone();
    match name {
        "review_consented_providers" => {
            to_json(&review::consented_providers(&coordinator, &user_id)?)
        }
        "review_grant_provider_consent" => {
            let args: HarnessArgs = decode(payload)?;
            review::grant_provider_consent(&coordinator, &user_id, &args.harness_id)?;
            to_json(&())
        }
        "review_revoke_provider_consent" => {
            review::revoke_provider_consent(&coordinator, &user_id)?;
            to_json(&())
        }
        "review_secret_shaped_paths" => {
            let args: PathsArgs = decode(payload)?;
            to_json(&review::secret_shaped_paths(&args.paths))
        }
        "review_list_workspace_batches" => {
            let args: ThreadArgs = decode(payload)?;
            to_json(&review::list_workspace_batches(
                &coordinator,
                &user_id,
                &args.thread_id,
            )?)
        }
        "review_workspace_comments" => {
            let args: BatchArgs = decode(payload)?;
            to_json(&review::workspace_comments(
                &coordinator,
                &user_id,
                &args.batch_id,
            )?)
        }
        "review_current_tree" => {
            let args: ThreadArgs = decode(payload)?;
            to_json(&services.runtime.block_on(review::current_workspace_tree(
                &coordinator,
                user_id,
                args.thread_id,
            ))?)
        }
        "review_prepare_worktree" => {
            let args: ThreadArgs = decode(payload)?;
            prepare_worktree_review(services, &user_id, &args.thread_id)?;
            to_json(&())
        }
        "review_workspace_finding_view" => {
            let args: FindingArgs = decode(payload)?;
            to_json(&services.runtime.block_on(review::workspace_finding_view(
                &coordinator,
                user_id,
                args.batch_id,
                args.comment_id,
            ))?)
        }
        "review_operation_status" => {
            let args: OperationArgs = decode(payload)?;
            to_json(&review::operation_status(
                &coordinator,
                &user_id,
                &args.operation_id,
            )?)
        }
        "review_stop_run" => {
            let args: RunArgs = decode(payload)?;
            services
                .runtime
                .block_on(review::stop_runs(&coordinator, &user_id, move |record| {
                    record.run_id == args.run_id
                }));
            to_json(&())
        }
        "review_stop_batch" => {
            let args: BatchArgs = decode(payload)?;
            services
                .runtime
                .block_on(review::stop_runs(&coordinator, &user_id, move |record| {
                    record.batch_id == args.batch_id
                }));
            to_json(&())
        }
        "review_reconcile" => {
            services
                .runtime
                .block_on(review::reconcile(coordinator, user_id));
            to_json(&())
        }
        "review_start_plan_batch" => {
            let args: StartPlanArgs = decode(payload)?;
            to_json(&services.runtime.block_on(review::start_plan_review(
                coordinator,
                PlanReviewStartRequest {
                    operation_id: args.operation_id,
                    batch_id: args.batch_id,
                    organization_id: args.organization_id,
                    plan_id: args.plan_id,
                    slug: args.slug,
                    worktree_path: args.worktree_path,
                    plan_revision_id: args.plan_revision_id,
                    reviewers: args.reviewers,
                    user_id,
                },
            ))?)
        }
        "review_start_workspace_batch" => {
            let args: StartWorkspaceArgs = decode(payload)?;
            to_json(&services.runtime.block_on(review::start_workspace_review(
                coordinator,
                WorkspaceReviewStartRequest {
                    operation_id: args.operation_id,
                    batch_id: args.batch_id,
                    thread_id: args.thread_id,
                    reviewers: args.reviewers,
                    secrets_acknowledged: args.secrets_acknowledged,
                    user_id,
                },
            ))?)
        }
        other => Err(unsupported(other)),
    }
}

/// Authorize a worktree by its owned thread before publishing the local skill.
///
/// The renderer supplies only an opaque thread id. It never chooses a path for
/// a filesystem write, and a stale or foreign thread cannot receive a skill.
fn prepare_worktree_review(
    services: &Services,
    user_id: &str,
    thread_id: &str,
) -> Result<(), ServiceError> {
    let thread = services
        .store
        .active_repository_thread(user_id, thread_id)
        .map_err(|_| ServiceError::internal())?
        .ok_or_else(|| {
            ServiceError::new(
                "worktree_unavailable",
                "Open an active worktree before starting a review.",
                true,
            )
        })?;
    let root = services
        .runtime
        .block_on(exec_domain::exec::registered_root(
            thread.worktree_path,
            services.store.clone(),
            user_id.to_owned(),
        ))?;
    publish_review_skill(&root).map_err(|_| {
        ServiceError::new(
            "review_skill_unavailable",
            "Couldn't prepare the review. Check the worktree and try again.",
            true,
        )
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct HarnessArgs {
    harness_id: String,
}

#[derive(Deserialize)]
struct PathsArgs {
    paths: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct ThreadArgs {
    thread_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct BatchArgs {
    batch_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct FindingArgs {
    batch_id: String,
    comment_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct OperationArgs {
    operation_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct RunArgs {
    run_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct StartPlanArgs {
    operation_id: String,
    batch_id: String,
    organization_id: String,
    plan_id: String,
    slug: String,
    worktree_path: String,
    plan_revision_id: String,
    reviewers: Vec<ReviewerSelection>,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct StartWorkspaceArgs {
    operation_id: String,
    batch_id: String,
    thread_id: String,
    reviewers: Vec<ReviewerSelection>,
    secrets_acknowledged: bool,
}

#[cfg(test)]
mod tests {
    use super::supports;

    #[test]
    fn exposes_exactly_the_review_unary_inventory() {
        let expected = [
            "review_consented_providers",
            "review_current_tree",
            "review_prepare_worktree",
            "review_grant_provider_consent",
            "review_list_workspace_batches",
            "review_operation_status",
            "review_reconcile",
            "review_revoke_provider_consent",
            "review_secret_shaped_paths",
            "review_start_plan_batch",
            "review_start_workspace_batch",
            "review_stop_batch",
            "review_stop_run",
            "review_workspace_comments",
            "review_workspace_finding_view",
        ];
        assert!(expected.iter().all(|name| supports(name)));
        assert!(!supports("review_start_workspace_stream"));
        assert!(!supports("harness_inventory"));
    }
}
