use super::super::super::advanced::PullRequestAdvancedAction;
use super::super::{client::Client, identity::ProviderRepository};
use super::{actions::draft_title, normalize, support::*};
use crate::reliability::ServiceError;
use serde_json::{json, Value};

pub async fn advanced_action(
    client: &Client,
    _repo: &ProviderRepository,
    request: &PullRequestAdvancedAction,
) -> Result<Value, ServiceError> {
    use PullRequestAdvancedAction::*;
    if matches!(request, FileViewed { .. }) {
        return Err(unsupported(
            "GitLab does not expose file-viewed state through this API.",
        ));
    }
    if matches!(
        request,
        RerunChecks {
            failed_only: false,
            ..
        }
    ) {
        return Err(unsupported("GitLab retries failed or canceled jobs here. Start a new pipeline on GitLab to rerun every job."));
    }
    let number = match request {
        Draft { number }
        | AutoMerge { number, .. }
        | Reviewers { number, .. }
        | Reaction { number, .. }
        | FileViewed { number, .. }
        | RerunChecks { number, .. } => *number,
    };
    let current = mr(client, number).await?;
    let base = format!("merge_requests/{number}");
    match request {
        Draft { .. } => {
            let result = client
                .request(
                    "PUT",
                    &base,
                    Some(json!({"title":draft_title(normalize::text(&current,"title"))})),
                )
                .await?;
            if result["draft"]
                .as_bool()
                .or_else(|| result["work_in_progress"].as_bool())
                != Some(true)
            {
                return Err(malformed());
            }
            Ok(result)
        }
        AutoMerge {
            method,
            head_oid,
            enabled,
            ..
        } => {
            require_head(&current, head_oid)?;
            if !enabled {
                let result = client
                    .request("POST", &format!("{base}/cancel_auto_merge"), None)
                    .await;
                return match result {
                    Err(error) if error.code == "provider_not_found" => {
                        client
                            .request(
                                "POST",
                                &format!("{base}/cancel_merge_when_pipeline_succeeds"),
                                None,
                            )
                            .await
                    }
                    result => result,
                };
            }
            merge_ready(&current)?;
            if !matches!(method.as_str(), "merge" | "squash") {
                return Err(unsupported("Choose the project's GitLab merge method."));
            }
            let project = client.request("GET", "", None).await?;
            let setting = normalize::text(&project, "squash_option");
            let squash = method == "squash";
            if (squash && setting == "never") || (!squash && setting == "always") {
                return Err(unsupported(
                    "Choose the merge method required by this GitLab project.",
                ));
            }
            let result=client
                .request(
                    "PUT",
                    &format!("{base}/merge"),
                    Some(json!({"sha":head_oid,"squash":squash,"auto_merge":true,"merge_when_pipeline_succeeds":true})),
                )
                .await?;
            if result["state"] != "merged"
                && result["auto_merge_enabled"] != true
                && result["auto_merge"] != true
                && result["merge_when_pipeline_succeeds"] != true
            {
                return Err(ServiceError::new("provider_action_blocked","GitLab has not enabled auto-merge. Refresh the merge request and check its requirements.",false));
            }
            Ok(result)
        }
        Reviewers { add, remove, .. } => {
            super::reviewers::update(client, number, &current, add, remove).await
        }
        Reaction {
            comment_id,
            target,
            reaction,
            ..
        } => {
            if *comment_id == 0
                || *comment_id > 9_007_199_254_740_991
                || !matches!(target.as_str(), "issueComment" | "reviewComment")
            {
                return Err(invalid());
            }
            let name = match reaction.as_str() {
                "+1" => "thumbsup",
                "-1" => "thumbsdown",
                "laugh" => "laughing",
                "confused" => "confused",
                "heart" => "heart",
                "hooray" => "tada",
                "rocket" => "rocket",
                "eyes" => "eyes",
                _ => return Err(invalid()),
            };
            let endpoint = format!("{base}/notes/{comment_id}");
            let note = client.request("GET", &endpoint, None).await?;
            if note["id"].as_u64() != Some(*comment_id) {
                return Err(malformed());
            }
            if note["system"] == true {
                return Err(unsupported(
                    "GitLab system events do not support this comment reaction.",
                ));
            }
            client
                .request(
                    "POST",
                    &format!("{endpoint}/award_emoji"),
                    Some(json!({"name":name})),
                )
                .await
        }
        RerunChecks { run_id, .. } => {
            super::checks::verify_pipeline(client, number, *run_id, &current).await?;
            client
                .request("POST", &format!("pipelines/{run_id}/retry"), None)
                .await
        }
        FileViewed { .. } => Err(invalid()),
    }
}
