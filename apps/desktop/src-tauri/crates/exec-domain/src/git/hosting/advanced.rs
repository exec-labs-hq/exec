//! Optional GitHub review controls share the core repository and mutation owners.
use super::{
    process::{api, invalid, Budget},
    query::{graphql, pull_request},
    repository,
};
use crate::reliability::ServiceError;
use serde::Deserialize;
use serde_json::{json, Value};
use std::path::Path;

#[derive(Debug, Clone, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum PullRequestAdvancedAction {
    Draft {
        number: u64,
    },
    AutoMerge {
        number: u64,
        method: String,
        head_oid: String,
        enabled: bool,
    },
    Reviewers {
        number: u64,
        add: Vec<String>,
        remove: Vec<String>,
    },
    Reaction {
        number: u64,
        comment_id: u64,
        target: String,
        reaction: String,
    },
    FileViewed {
        number: u64,
        path: String,
        viewed: bool,
    },
    RerunChecks {
        number: u64,
        run_id: u64,
        failed_only: bool,
    },
}

impl PullRequestAdvancedAction {
    fn number(&self) -> u64 {
        match self {
            Self::Draft { number }
            | Self::AutoMerge { number, .. }
            | Self::Reviewers { number, .. }
            | Self::Reaction { number, .. }
            | Self::FileViewed { number, .. }
            | Self::RerunChecks { number, .. } => *number,
        }
    }
}

pub(super) async fn execute(
    root: &Path,
    repo: &str,
    request: &PullRequestAdvancedAction,
    budget: &Budget,
) -> Result<Value, ServiceError> {
    let number = request.number();
    let pr = pull_request(root, repo, number, "id headRefOid state", budget).await?;
    let id = pr["id"].as_str().ok_or_else(invalid)?;
    match request {
        PullRequestAdvancedAction::Draft { .. } => {
            graphql(root, "mutation($id:ID!){convertPullRequestToDraft(input:{pullRequestId:$id}){pullRequest{id}}}".into(), json!({"id":id}), budget).await
        }
        PullRequestAdvancedAction::AutoMerge { method, head_oid, enabled, .. } => {
            repository::oid(head_oid)?;
            if pr["headRefOid"].as_str() != Some(head_oid) { return Err(super::process::invalid()); }
            let method = merge_method(method)?;
            let (query, vars) = if *enabled {
                ("mutation($id:ID!,$method:PullRequestMergeMethod!,$head:GitObjectID!){enablePullRequestAutoMerge(input:{pullRequestId:$id,mergeMethod:$method,expectedHeadOid:$head}){pullRequest{id}}}", json!({"id":id,"method":method,"head":head_oid}))
            } else {
                ("mutation($id:ID!){disablePullRequestAutoMerge(input:{pullRequestId:$id}){pullRequest{id}}}", json!({"id":id}))
            };
            graphql(root, query.into(), vars, budget).await
        }
        PullRequestAdvancedAction::Reviewers { add, remove, .. } => {
            validate_reviewers(add, remove)?;
            // A single request has one effect; changing both lists would permit ambiguous partial success.
            let (method, reviewers) = if add.is_empty() { ("DELETE", remove) } else { ("POST", add) };
            api(root, method, &format!("repos/{repo}/pulls/{number}/requested_reviewers"), Some(&json!({"reviewers":reviewers})), budget).await
        }
        PullRequestAdvancedAction::Reaction { comment_id, target, reaction, .. } => {
            let collection = reaction_collection(target, reaction, *comment_id)?;
            let endpoint = format!("repos/{repo}/{collection}/comments/{comment_id}");
            let comment = api(root,"GET",&endpoint,None,budget).await?;
            let (field, resource) = if collection == "issues" { ("issue_url","issues") } else { ("pull_request_url","pulls") };
            let expected = format!("https://api.github.com/repos/{repo}/{resource}/{number}");
            if !comment[field].as_str().is_some_and(|url| url.eq_ignore_ascii_case(&expected)) { return Err(invalid()); }
            api(root,"POST",&format!("{endpoint}/reactions"),Some(&json!({"content":reaction})),budget).await
        }
        PullRequestAdvancedAction::FileViewed { path, viewed, .. } => {
            super::super::safe_relative_path(path)?;
            repository::text(path,4096,true)?;
            let mutation = if *viewed { "markFileAsViewed" } else { "unmarkFileAsViewed" };
            graphql(root,format!("mutation($id:ID!,$path:String!){{{mutation}(input:{{pullRequestId:$id,path:$path}}){{clientMutationId}}}}"),json!({"id":id,"path":path}),budget).await
        }
        PullRequestAdvancedAction::RerunChecks { run_id, failed_only, .. } => {
            super::checks::verified_run(root,repo,number,*run_id,budget).await?;
            let suffix = if *failed_only { "rerun-failed-jobs" } else { "rerun" };
            api(root,"POST",&format!("repos/{repo}/actions/runs/{run_id}/{suffix}"),None,budget).await
        }
    }
}

pub(super) fn validate_request(request: &PullRequestAdvancedAction) -> Result<(), ServiceError> {
    repository::number(request.number())?;
    match request {
        PullRequestAdvancedAction::AutoMerge {
            method, head_oid, ..
        } => {
            repository::oid(head_oid)?;
            merge_method(method)?;
        }
        PullRequestAdvancedAction::Reviewers { add, remove, .. } => {
            validate_reviewers(add, remove)?
        }
        PullRequestAdvancedAction::Reaction {
            comment_id,
            target,
            reaction,
            ..
        } => {
            reaction_collection(target, reaction, *comment_id)?;
        }
        PullRequestAdvancedAction::FileViewed { path, .. } => {
            super::super::safe_relative_path(path)?;
            repository::text(path, 4096, true)?;
        }
        PullRequestAdvancedAction::RerunChecks { run_id: 0, .. } => return Err(invalid()),
        _ => {}
    }
    Ok(())
}

pub(super) fn merge_method(value: &str) -> Result<&str, ServiceError> {
    match value {
        "squash" => Ok("SQUASH"),
        "merge" => Ok("MERGE"),
        "rebase" => Ok("REBASE"),
        _ => Err(invalid()),
    }
}

pub(super) fn validate_reviewers(add: &[String], remove: &[String]) -> Result<(), ServiceError> {
    let users = if add.is_empty() {
        remove
    } else if remove.is_empty() {
        add
    } else {
        return Err(invalid());
    };
    if users.is_empty()
        || users.len() > 15
        || users.iter().any(|user| {
            user.is_empty()
                || user.len() > 39
                || user.starts_with('-')
                || user.ends_with('-')
                || !user.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
        })
    {
        return Err(invalid());
    }
    Ok(())
}

pub(super) fn reaction_collection<'a>(
    target: &'a str,
    reaction: &str,
    id: u64,
) -> Result<&'a str, ServiceError> {
    if id == 0
        || !matches!(
            reaction,
            "+1" | "-1" | "laugh" | "confused" | "heart" | "hooray" | "rocket" | "eyes"
        )
    {
        return Err(invalid());
    }
    match target {
        "issueComment" => Ok("issues"),
        "reviewComment" => Ok("pulls"),
        _ => Err(invalid()),
    }
}
