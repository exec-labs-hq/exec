use super::process::{api, invalid, unavailable, Budget};
use super::query;
use super::repository::{number, oid, text};
use super::types::{DiffSide, MergeMethod, PullRequestAction, ReviewEvent};
use crate::reliability::ServiceError;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, Mutex, OnceLock, Weak};

type MutationLocks = Mutex<HashMap<String, Weak<tokio::sync::Mutex<()>>>>;
pub(super) fn mutation_lock(
    repository: &str,
) -> Result<tokio::sync::OwnedMutexGuard<()>, ServiceError> {
    let repository_key = repository.to_ascii_lowercase();
    let repository = repository_key.as_str();
    static LOCKS: OnceLock<MutationLocks> = OnceLock::new();
    let mut locks = LOCKS
        .get_or_init(Mutex::default)
        .lock()
        .map_err(|_| unavailable())?;
    locks.retain(|_, lock| lock.strong_count() > 0);
    if locks.len() >= 128 && !locks.contains_key(repository) {
        return Err(busy());
    }
    let lock = locks
        .get(repository)
        .and_then(Weak::upgrade)
        .unwrap_or_else(|| {
            let lock = Arc::new(tokio::sync::Mutex::new(()));
            locks.insert(repository.into(), Arc::downgrade(&lock));
            lock
        });
    lock.try_lock_owned().map_err(|_| busy())
}
fn busy() -> ServiceError {
    ServiceError::new(
        "github_busy",
        "A pull request action is already running. Wait for it to finish, then try again.",
        true,
    )
}

pub(super) async fn perform(
    root: &Path,
    repository: &str,
    request: &PullRequestAction,
    budget: &Budget,
    head_repository: &str,
) -> Result<Value, ServiceError> {
    use PullRequestAction::*;
    match request {
        Create { .. } => {
            super::create::create(root, repository, head_repository, request, budget).await
        }
        Comment { number: n, body } => {
            number(*n)?;
            text(body, 65_536, true)?;
            query::pull_request(root, repository, *n, "id", budget).await?;
            api(
                root,
                "POST",
                &format!("repos/{repository}/issues/{n}/comments"),
                Some(&json!({"body":body})),
                budget,
            )
            .await
        }
        Reply {
            number: n,
            comment_id,
            body,
        } => {
            number(*n)?;
            text(body, 65_536, true)?;
            if *comment_id == 0 || *comment_id > 9_007_199_254_740_991 {
                return Err(invalid());
            }
            let comment = api(
                root,
                "GET",
                &format!("repos/{repository}/pulls/comments/{comment_id}"),
                None,
                budget,
            )
            .await?;
            if !super::repository::comment_belongs_to_pr(&comment, repository, *n) {
                return Err(invalid());
            }
            api(
                root,
                "POST",
                &format!("repos/{repository}/pulls/{n}/comments/{comment_id}/replies"),
                Some(&json!({"body":body})),
                budget,
            )
            .await
        }
        Review {
            number: n,
            event,
            body,
            head_oid,
        } => {
            number(*n)?;
            oid(head_oid)?;
            let pr = query::pull_request(root, repository, *n, "headRefOid", budget).await?;
            require_head(&pr, head_oid)?;
            text(body, 65_536, !matches!(event, ReviewEvent::Approve))?;
            let event = match event {
                ReviewEvent::Comment => "COMMENT",
                ReviewEvent::Approve => "APPROVE",
                ReviewEvent::RequestChanges => "REQUEST_CHANGES",
            };
            api(
                root,
                "POST",
                &format!("repos/{repository}/pulls/{n}/reviews"),
                Some(&json!({"event":event,"body":body,"commit_id":head_oid})),
                budget,
            )
            .await
        }
        ResolveThread {
            number: n,
            thread_id,
            resolved,
        } => {
            query::verified_thread(root, repository, *n, thread_id, "id", budget).await?;
            let mutation = if *resolved {
                "resolveReviewThread"
            } else {
                "unresolveReviewThread"
            };
            query::graphql(root,format!("mutation($id:ID!){{{mutation}(input:{{threadId:$id}}){{thread{{id isResolved}}}}}}"),json!({"id":thread_id}),budget).await
        }
        Merge {
            number: n,
            method,
            head_oid,
        } => {
            number(*n)?;
            oid(head_oid)?;
            let method = match method {
                MergeMethod::Squash => "squash",
                MergeMethod::Merge => "merge",
                MergeMethod::Rebase => "rebase",
            };
            let result = api(
                root,
                "PUT",
                &format!("repos/{repository}/pulls/{n}/merge"),
                Some(&json!({"sha":head_oid,"merge_method":method})),
                budget,
            )
            .await?;
            if result["merged"].as_bool() != Some(true) {
                return Err(ServiceError::new("github_merge_blocked","This pull request cannot be merged yet. Refresh its checks and review requirements.",false));
            }
            Ok(json!({"merged":true}))
        }
        Ready { number: n } => {
            number(*n)?;
            let pr = query::pull_request(root, repository, *n, "id", budget).await?;
            query::graphql(root,"mutation($id:ID!){markPullRequestReadyForReview(input:{pullRequestId:$id}){pullRequest{id isDraft}}}".into(),json!({"id":pr["id"]}),budget).await
        }
        Close { number: n } | Reopen { number: n } => {
            number(*n)?;
            let state = if matches!(request, Close { .. }) {
                "closed"
            } else {
                "open"
            };
            api(
                root,
                "PATCH",
                &format!("repos/{repository}/pulls/{n}"),
                Some(&json!({"state":state})),
                budget,
            )
            .await
        }
        Edit { .. } => super::edit::edit(root, repository, request, budget).await,
        InlineComment {
            number: n,
            path,
            line,
            side,
            body,
            commit_oid,
        } => {
            number(*n)?;
            text(path, 4096, true)?;
            super::super::safe_relative_path(path)?;
            text(body, 65_536, true)?;
            oid(commit_oid)?;
            if *line == 0 || *line > i32::MAX as u64 {
                return Err(invalid());
            }
            let pr = query::pull_request(root, repository, *n, "headRefOid", budget).await?;
            if pr["headRefOid"].as_str() != Some(commit_oid) {
                return Err(ServiceError::new(
                    "github_head_changed",
                    "This pull request has new commits. Refresh the diff before commenting.",
                    true,
                ));
            }
            let side = match side {
                DiffSide::Left => "LEFT",
                DiffSide::Right => "RIGHT",
            };
            api(root,"POST",&format!("repos/{repository}/pulls/{n}/comments"),Some(&json!({"body":body,"path":path,"line":line,"side":side,"commit_id":commit_oid})),budget).await
        }
    }
}

pub(super) fn require_head(pr: &Value, expected: &str) -> Result<(), ServiceError> {
    if pr["headRefOid"].as_str() != Some(expected) {
        Err(ServiceError::new(
            "github_head_changed",
            "This pull request has new commits. Refresh before continuing.",
            true,
        ))
    } else {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn same_repository_mutations_fail_fast_and_release_on_completion() {
        let first = mutation_lock("fixture/lock").unwrap();
        assert_eq!(
            mutation_lock("fixture/lock").unwrap_err().code,
            "github_busy"
        );
        assert_eq!(
            mutation_lock("FIXTURE/Lock").unwrap_err().code,
            "github_busy"
        );
        assert!(mutation_lock("fixture/other").is_ok());
        drop(first);
        assert!(mutation_lock("fixture/lock").is_ok());
    }
}
