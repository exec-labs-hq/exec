//! Daemon-owned dispatch for the portable `.exec` plan workspace.

mod common;
mod current_tasks;
mod drafts;
mod ingest;
mod observations;
mod publishing;
mod reviews;

use exec_domain::reliability::ServiceError;

use super::support::{decode, unsupported};
use crate::dispatch::RequestContext;
use crate::services::Services;

pub(super) fn supports(name: &str) -> bool {
    matches!(
        name,
        "exec_ingest"
            | "exec_ingest_ai_review"
            | "exec_plan_content_drift"
            | "exec_plan_git_propagation"
            | "exec_prepare_ai_review"
            | "exec_prepare_current_task"
            | "exec_publish"
            | "exec_read_ai_proposal"
            | "exec_read_current_task"
            | "exec_read_plan"
            | "exec_reindex"
            | "exec_scaffold_repo"
            | "exec_write_plan"
            | "exec_write_plan_notes"
    )
}

pub(super) fn dispatch(
    services: &Services,
    context: &RequestContext,
    name: &str,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    let user_id = context.principal.user_id.clone();
    match name {
        "exec_read_plan" => drafts::read(services, user_id, decode(payload)?),
        "exec_write_plan" => drafts::write(services, user_id, decode(payload)?),
        "exec_write_plan_notes" => drafts::write_notes(services, user_id, decode(payload)?),
        "exec_prepare_current_task" => current_tasks::prepare(services, user_id, decode(payload)?),
        "exec_read_current_task" => current_tasks::read(services, user_id, decode(payload)?),
        "exec_plan_content_drift" => {
            observations::content_drift(services, user_id, decode(payload)?)
        }
        "exec_plan_git_propagation" => {
            observations::git_propagation(services, user_id, decode(payload)?)
        }
        "exec_scaffold_repo" => observations::scaffold(services, user_id, decode(payload)?),
        "exec_prepare_ai_review" => reviews::prepare(services, user_id, decode(payload)?),
        "exec_read_ai_proposal" => reviews::read_proposal(services, user_id, decode(payload)?),
        "exec_ingest_ai_review" => reviews::ingest(services, user_id, decode(payload)?),
        "exec_publish" => publishing::publish(services, user_id, decode(payload)?),
        "exec_reindex" => publishing::reindex(services, user_id, decode(payload)?),
        "exec_ingest" => ingest::run(services, user_id, decode(payload)?),
        other => Err(unsupported(other)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn owns_exact_exec_unary_inventory() {
        assert!(supports("exec_publish"));
        assert!(supports("exec_ingest_ai_review"));
        assert!(!supports("exec_bind_plan_worktree"));
        assert!(!supports("exec_claim_plan_implementation_worktree"));
        assert!(!supports("exec_get_plan_implementation_worktree"));
        assert!(!supports("exec_list_plan_worktree_bindings"));
        assert!(!supports("exec_materialize_plan_implementation_snapshot"));
        assert!(!supports("exec_plan_base_drift"));
        assert!(!supports("exec_recover_plan_worktree_bindings"));
        assert!(!supports(
            "exec_release_unusable_plan_implementation_worktree"
        ));
        assert!(!supports("exec_scan_worktree_plans"));
        assert!(!supports("harness_conversation_open"));
    }
}
