use super::super::super::files::PullRequestFileRequest;
use super::super::{client::Client, identity::ProviderRepository};
use super::{normalize, support::*};
use crate::reliability::ServiceError;
use serde_json::{json, Value};

pub(super) async fn find_diff(
    client: &Client,
    number: u64,
    path: &str,
) -> Result<Value, ServiceError> {
    text(path, 4096, true)?;
    super::super::super::super::safe_relative_path(path)?;
    for page in 1..=100 {
        let response = client
            .request(
                "GET",
                &list(&format!("merge_requests/{number}/diffs"), page),
                None,
            )
            .await?;
        let rows = array(&response)?;
        if let Some(diff) = rows.iter().find(|diff| {
            diff["new_path"].as_str() == Some(path) || diff["old_path"].as_str() == Some(path)
        }) {
            return Ok(diff.clone());
        }
        if rows.len() < 100 {
            return Err(ServiceError::new(
                "provider_file_missing",
                "This file is unavailable in the merge request. Refresh its files.",
                false,
            ));
        }
    }
    Err(unsupported(
        "This merge request has too many files to preview here. Open it on GitLab to continue.",
    ))
}

pub(super) fn patch(diff: &Value) -> Value {
    let source = normalize::text(diff, "diff");
    let unavailable =
        diff["too_large"] == true || diff["collapsed"] == true || source.len() > 512 * 1024;
    if unavailable {
        return json!({"patch":"","tooLarge":true});
    }
    if source.is_empty() {
        return json!({"patch":"","tooLarge":diff["new_file"]==true||diff["deleted_file"]==true});
    }
    let old = format!("a/{}", normalize::text(diff, "old_path"));
    let new = format!("b/{}", normalize::text(diff, "new_path"));
    let old_header = if diff["new_file"] == true {
        "/dev/null".to_owned()
    } else {
        format!("{old:?}")
    };
    let new_header = if diff["deleted_file"] == true {
        "/dev/null".to_owned()
    } else {
        format!("{new:?}")
    };
    json!({"patch":format!("diff --git {old:?} {new:?}\n--- {old_header}\n+++ {new_header}\n{source}"),"tooLarge":false})
}

pub async fn file_patch(
    client: &Client,
    _repo: &ProviderRepository,
    request: &PullRequestFileRequest,
) -> Result<Value, ServiceError> {
    number(request.number)?;
    oid(&request.head_oid)?;
    let before = mr(client, request.number).await?;
    require_head(&before, &request.head_oid)?;
    let diff = find_diff(client, request.number, &request.path).await?;
    let after = mr(client, request.number).await?;
    require_head(&after, &request.head_oid)?;
    Ok(patch(&diff))
}
