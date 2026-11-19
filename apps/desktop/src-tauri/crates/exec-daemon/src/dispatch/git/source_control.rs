//! Source control commands retain the authenticated registered-root boundary.

use exec_domain::git::{self, hosting};
use exec_domain::reliability::ServiceError;
use serde::Deserialize;

use super::super::support::{decode, to_json, unsupported};
use super::super::RequestContext;
use crate::services::Services;

pub(super) fn supports(name: &str) -> bool {
    matches!(
        name,
        "git_workspace_snapshot"
            | "git_workspace_history"
            | "git_workspace_compare"
            | "git_workspace_commit_diff"
            | "git_workspace_diff"
            | "git_workspace_action"
            | "git_pr_snapshot"
            | "git_pr_list"
            | "git_pr_page"
            | "git_pr_action"
            | "git_pr_advanced_action"
            | "git_pr_check_log"
            | "git_pr_file_patch"
    )
}

pub(super) fn dispatch(
    services: &Services,
    context: &RequestContext,
    name: &str,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    match name {
        "git_workspace_snapshot" => {
            let args: super::WorktreeArgs = decode(payload)?;
            let root =
                super::registered_root(services, &context.principal.user_id, &args.worktree_path)?;
            to_json(&services.runtime.block_on(git::workspace_snapshot(&root))?)
        }
        "git_workspace_diff" => {
            let args: DiffArgs = decode(payload)?;
            let root =
                super::registered_root(services, &context.principal.user_id, &args.worktree_path)?;
            to_json(&services.runtime.block_on(git::workspace_diff(
                &root,
                &args.path,
                args.staged,
            ))?)
        }
        "git_workspace_history" => {
            let args: RequestArgs<git::WorkspaceHistoryRequest> = decode(payload)?;
            let root =
                super::registered_root(services, &context.principal.user_id, &args.worktree_path)?;
            to_json(
                &services
                    .runtime
                    .block_on(git::workspace_history(&root, &args.request))?,
            )
        }
        "git_workspace_compare" => {
            let args: RequestArgs<git::WorkspaceCompareRequest> = decode(payload)?;
            let root =
                super::registered_root(services, &context.principal.user_id, &args.worktree_path)?;
            to_json(
                &services
                    .runtime
                    .block_on(git::workspace_compare(&root, &args.request))?,
            )
        }
        "git_workspace_commit_diff" => {
            let args: RequestArgs<git::WorkspaceCommitDiffRequest> = decode(payload)?;
            let root =
                super::registered_root(services, &context.principal.user_id, &args.worktree_path)?;
            to_json(
                &services
                    .runtime
                    .block_on(git::workspace_commit_diff(&root, &args.request))?,
            )
        }
        "git_workspace_action" => {
            let args: ActionArgs<git::WorkspaceAction> = decode(payload)?;
            let root =
                super::registered_root(services, &context.principal.user_id, &args.worktree_path)?;
            services
                .runtime
                .block_on(git::workspace_action(&root, args.action))?;
            Ok(serde_json::Value::Null)
        }
        "git_pr_snapshot" => {
            let args: PullRequestArgs = decode(payload)?;
            let root =
                super::registered_root(services, &context.principal.user_id, &args.worktree_path)?;
            to_json(
                &services
                    .runtime
                    .block_on(hosting::snapshot(&root, args.number))?,
            )
        }
        "git_pr_list" => {
            let args: HostedRequestArgs<hosting::PullRequestListRequest> = decode(payload)?;
            let root =
                super::registered_root(services, &context.principal.user_id, &args.worktree_path)?;
            services
                .runtime
                .block_on(hosting::list(&root, &args.request, &args.repository_key))
        }
        "git_pr_page" => {
            let args: HostedRequestArgs<hosting::PullRequestPageRequest> = decode(payload)?;
            let root =
                super::registered_root(services, &context.principal.user_id, &args.worktree_path)?;
            to_json(&services.runtime.block_on(hosting::page(
                &root,
                &args.request,
                &args.repository_key,
            ))?)
        }
        "git_pr_action" => {
            let args: HostedActionArgs<hosting::PullRequestAction> = decode(payload)?;
            let root =
                super::registered_root(services, &context.principal.user_id, &args.worktree_path)?;
            services
                .runtime
                .block_on(hosting::action(&root, &args.action, &args.repository_key))
        }
        "git_pr_advanced_action" => {
            let args: HostedActionArgs<hosting::PullRequestAdvancedAction> = decode(payload)?;
            let root =
                super::registered_root(services, &context.principal.user_id, &args.worktree_path)?;
            services.runtime.block_on(hosting::advanced_action(
                &root,
                &args.action,
                &args.repository_key,
            ))
        }
        "git_pr_check_log" => {
            let args: HostedRequestArgs<hosting::PullRequestCheckLogRequest> = decode(payload)?;
            let root =
                super::registered_root(services, &context.principal.user_id, &args.worktree_path)?;
            services.runtime.block_on(hosting::check_log(
                &root,
                &args.request,
                &args.repository_key,
            ))
        }
        "git_pr_file_patch" => {
            let args: HostedRequestArgs<hosting::PullRequestFileRequest> = decode(payload)?;
            let root =
                super::registered_root(services, &context.principal.user_id, &args.worktree_path)?;
            services.runtime.block_on(hosting::file_patch(
                &root,
                &args.request,
                &args.repository_key,
            ))
        }
        other => Err(unsupported(other)),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct DiffArgs {
    worktree_path: String,
    path: String,
    staged: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct ActionArgs<T> {
    worktree_path: String,
    action: T,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct PullRequestArgs {
    worktree_path: String,
    number: Option<u64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct RequestArgs<T> {
    worktree_path: String,
    request: T,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct HostedActionArgs<T> {
    worktree_path: String,
    repository_key: String,
    action: T,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct HostedRequestArgs<T> {
    worktree_path: String,
    repository_key: String,
    request: T,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn source_control_commands_are_explicitly_routed() {
        for name in [
            "git_workspace_snapshot",
            "git_workspace_history",
            "git_workspace_compare",
            "git_workspace_commit_diff",
            "git_workspace_diff",
            "git_workspace_action",
            "git_pr_snapshot",
            "git_pr_list",
            "git_pr_page",
            "git_pr_action",
            "git_pr_advanced_action",
            "git_pr_check_log",
            "git_pr_file_patch",
        ] {
            assert!(supports(name));
            assert!(super::super::supports(name));
        }
        assert!(!supports("git_execute"));
        assert!(!supports("git_status"));
    }

    #[test]
    fn source_control_payloads_never_accept_an_account_or_extra_arguments() {
        assert!(
            serde_json::from_value::<PullRequestArgs>(serde_json::json!({
                "worktree_path":"/repo", "number":42, "user_id":"foreign"
            }))
            .is_err()
        );
        assert!(serde_json::from_value::<DiffArgs>(serde_json::json!({
            "worktree_path":"/repo", "path":"file.txt", "staged":true, "args":["--exec"]
        }))
        .is_err());
        assert!(
            serde_json::from_value::<PullRequestArgs>(serde_json::json!({
                "worktree_path":"/repo", "number":-1
            }))
            .is_err()
        );
    }
}
