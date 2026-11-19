use super::super::super::types::{MergeMethod, PullRequestAction, ReviewEvent};
use super::super::{client::Client, identity::ProviderRepository};
use super::{normalize, support::*};
use crate::reliability::ServiceError;
use serde_json::{json, Value};

pub async fn action(
    client: &Client,
    repo: &ProviderRepository,
    branch: &str,
    request: &PullRequestAction,
) -> Result<Value, ServiceError> {
    use PullRequestAction::*;
    if matches!(
        request,
        Review {
            event: ReviewEvent::RequestChanges,
            ..
        }
    ) {
        return Err(unsupported("GitLab does not expose a request-changes review action through this API. Add a discussion or open the merge request on GitLab."));
    }
    if matches!(
        request,
        Merge {
            method: MergeMethod::Rebase,
            ..
        }
    ) {
        return Err(unsupported("GitLab uses the project's merge strategy. Rebase the branch separately and review its new commits before merging."));
    }
    let project = client.request("GET", "", None).await?;
    super::trust::project(&project, repo)?;
    if let Create {
        title,
        body,
        base,
        draft,
        head_oid,
    } = request
    {
        text(title, 255, true)?;
        text(body, 65_536, false)?;
        text(base, 255, true)?;
        text(branch, 255, true)?;
        oid(head_oid)?;
        let published = client
            .request(
                "GET",
                &format!("repository/branches/{}", segment(branch)),
                None,
            )
            .await
            .map_err(|error| {
                if error.code == "provider_not_found" {
                    publish_required()
                } else {
                    error
                }
            })?;
        if published.pointer("/commit/id").and_then(Value::as_str) != Some(head_oid) {
            return Err(publish_required());
        }
        return client.request("POST","merge_requests",Some(json!({"source_branch":branch,"target_branch":base,"title":if *draft{draft_title(title)}else{title.to_owned()},"description":body}))).await;
    }
    let number = match request {
        Comment { number, .. }
        | Reply { number, .. }
        | Review { number, .. }
        | ResolveThread { number, .. }
        | Merge { number, .. }
        | Ready { number }
        | Close { number }
        | Reopen { number }
        | Edit { number, .. }
        | InlineComment { number, .. } => *number,
        Create { .. } => return Err(invalid()),
    };
    let current = trusted_mr(client, repo, number).await?;
    super::trust::target(&current, &project)?;
    if matches!(
        request,
        Merge { .. }
            | Ready { .. }
            | Close { .. }
            | Review {
                event: ReviewEvent::Approve,
                ..
            }
    ) {
        open(&current)?;
    }
    if matches!(request, Reopen { .. }) && current["state"] != "closed" {
        return Err(unsupported(
            "Only a closed GitLab merge request can be reopened.",
        ));
    }
    let base = format!("merge_requests/{number}");
    match request {
        Comment { body, .. } => {
            text(body, 65_536, true)?;
            client
                .request("POST", &format!("{base}/notes"), Some(json!({"body":body})))
                .await
        }
        Reply {
            comment_id, body, ..
        } => {
            text(body, 65_536, true)?;
            let id = super::discussions::find(client, number, *comment_id).await?;
            client
                .request(
                    "POST",
                    &format!("{base}/discussions/{}/notes", segment(&id)),
                    Some(json!({"body":body})),
                )
                .await
        }
        ResolveThread {
            thread_id,
            resolved,
            ..
        } => {
            discussion_id(thread_id)?;
            let endpoint = format!("{base}/discussions/{}", segment(thread_id));
            let discussion = client.request("GET", &endpoint, None).await?;
            if discussion["id"].as_str() != Some(thread_id) {
                return Err(malformed());
            }
            if !array(&discussion["notes"])?
                .iter()
                .any(|note| note["resolvable"] == true)
            {
                return Err(unsupported(
                    "This GitLab discussion cannot be resolved through this action.",
                ));
            }
            client
                .request("PUT", &endpoint, Some(json!({"resolved":resolved})))
                .await
        }
        Review {
            event,
            body,
            head_oid,
            ..
        } => {
            require_head(&current, head_oid)?;
            text(body, 65_536, !matches!(event, ReviewEvent::Approve))?;
            if matches!(event, ReviewEvent::Comment) {
                return client
                    .request("POST", &format!("{base}/notes"), Some(json!({"body":body})))
                    .await;
            }
            let approved = client
                .request(
                    "POST",
                    &format!("{base}/approve"),
                    Some(json!({"sha":head_oid})),
                )
                .await?;
            if !body.trim().is_empty() {
                client.request("POST",&format!("{base}/notes"),Some(json!({"body":body}))).await.map_err(|_|ServiceError::new("provider_partial_success","Approval was saved, but the accompanying comment may not have been. Refresh the merge request before posting it separately.",false))?;
            }
            Ok(approved)
        }
        Merge {
            method, head_oid, ..
        } => {
            require_head(&current, head_oid)?;
            merge_ready(&current)?;
            let squash = matches!(method, MergeMethod::Squash);
            let setting = normalize::text(&project, "squash_option");
            if (squash && setting == "never") || (!squash && setting == "always") {
                return Err(unsupported(
                    "Choose the merge method required by this GitLab project.",
                ));
            }
            let result = client
                .request(
                    "PUT",
                    &format!("{base}/merge"),
                    Some(json!({"sha":head_oid,"squash":squash,"auto_merge":false})),
                )
                .await?;
            if result["state"] != "merged" {
                return Err(ServiceError::new("provider_action_blocked","GitLab has not merged this request. Refresh its checks and merge requirements.",false));
            }
            Ok(result)
        }
        Ready { .. } => {
            let title = ready_title(normalize::text(&current, "title"));
            text(&title, 255, true)?;
            let result = client
                .request("PUT", &base, Some(json!({"title":title})))
                .await?;
            if result["draft"] == true || result["work_in_progress"] == true {
                return Err(unsupported(
                    "Update the draft title on GitLab before marking this merge request ready.",
                ));
            }
            Ok(result)
        }
        Close { .. } | Reopen { .. } => client
            .request(
                "PUT",
                &base,
                Some(json!({"state_event":if matches!(request,Close{..}){"close"}else{"reopen"}})),
            )
            .await,
        Edit {
            title,
            body,
            expected_title,
            expected_body,
            ..
        } => {
            text(title, 255, true)?;
            text(body, 65_536, false)?;
            text(expected_title, 255, true)?;
            text(expected_body, 65_536, false)?;
            if normalize::text(&current, "title") != expected_title
                || normalize::text(&current, "description") != expected_body
            {
                return Err(ServiceError::new("provider_pr_changed","This merge request was edited elsewhere. Refresh and review your draft before saving.",false));
            }
            client
                .request(
                    "PUT",
                    &base,
                    Some(json!({"title":title,"description":body})),
                )
                .await
        }
        InlineComment {
            path,
            line,
            side,
            body,
            commit_oid,
            ..
        } => {
            text(body, 65_536, true)?;
            require_head(&current, commit_oid)?;
            let diff = super::files::find_diff(client, number, path).await?;
            let position = super::position::position(&current, &diff, side, *line)?;
            require_head(&mr(client, number).await?, commit_oid)?;
            client
                .request(
                    "POST",
                    &format!("{base}/discussions"),
                    Some(json!({"body":body,"position":position})),
                )
                .await
        }
        Create { .. } => Err(invalid()),
    }
}

pub(super) fn draft_title(title: &str) -> String {
    if ready_title(title) != title.trim() {
        title.to_owned()
    } else {
        format!("Draft: {title}")
    }
}
pub(super) fn ready_title(title: &str) -> String {
    let mut title = title.trim();
    loop {
        let lower = title.to_ascii_lowercase();
        let prefix = ["draft:", "wip:", "[draft]", "[wip]", "(draft)", "(wip)"]
            .iter()
            .find(|prefix| lower.starts_with(**prefix))
            .copied();
        if let Some(prefix) = prefix {
            title = title[prefix.len()..].trim_start();
        } else {
            return title.to_owned();
        }
    }
}
