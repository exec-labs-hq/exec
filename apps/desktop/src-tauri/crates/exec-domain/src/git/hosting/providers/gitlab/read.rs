use super::super::super::types::{Collection, PullRequestPageRequest};
use super::super::{client::Client, identity::ProviderRepository};
use super::{normalize, support::*};
use crate::reliability::ServiceError;
use serde_json::{json, Value};

pub(super) fn capabilities(project: &Value, approve: bool) -> Value {
    let squash = normalize::text(project, "squash_option");
    let methods = if squash == "always" {
        vec!["squash"]
    } else if squash == "never" {
        vec!["merge"]
    } else {
        vec!["merge", "squash"]
    };
    json!({"comments":true,"threads":true,"reviews":true,"checks":true,"files":true,"lifecycle":true,"advanced":true,
        "create":true,"comment":true,"reply":true,"review":true,"approve":approve,"requestChanges":false,
        "inlineComment":true,"resolveThread":true,"merge":true,"mergeMethods":methods,"draft":true,"ready":true,
        "close":true,"reopen":true,"edit":true,"reviewers":true,"autoMerge":true,"reactions":true,
        "fileViewed":false,"rerunChecks":true,"rerunFailedChecksOnly":true,"checkLogs":true})
}

pub async fn snapshot(
    client: &Client,
    repo: &ProviderRepository,
    branch: &str,
    number: Option<u64>,
) -> Result<Value, ServiceError> {
    let project = client.request("GET", "", None).await?;
    super::trust::project(&project, repo)?;
    if project["id"].as_u64().is_none_or(|id| id == 0) {
        return Err(malformed());
    }
    let default_branch = project["default_branch"]
        .as_str()
        .ok_or_else(malformed)?
        .to_owned();
    let number = if let Some(number) = number {
        Some(number)
    } else {
        find_number(client, &project, branch).await?
    };
    let Some(number) = number else {
        return Ok(super::super::snapshot_value(
            repo,
            default_branch,
            None,
            capabilities(&project, false),
        ));
    };
    let mr = trusted_mr(client, repo, number).await?;
    super::trust::target(&mr, &project)?;
    let base = format!("merge_requests/{number}");
    let notes_url = format!("{base}/notes?per_page=100&order_by=created_at&sort=asc");
    let threads_url = list(&format!("{base}/discussions"), 1);
    let files_url = list(&format!("{base}/diffs"), 1);
    let checks_url = list(&format!("{base}/pipelines"), 1);
    let (notes, threads, files, checks) = tokio::try_join!(
        client.request("GET", &notes_url, None),
        client.request("GET", &threads_url, None),
        client.request("GET", &files_url, None),
        client.request("GET", &checks_url, None)
    )?;
    let approvals = client
        .request("GET", &format!("{base}/approvals"), None)
        .await;
    if let Err(error) = &approvals {
        if !matches!(
            error.code.as_str(),
            "provider_permission" | "provider_not_found" | "provider_auth_required"
        ) {
            return Err(error.clone());
        }
    }
    let approval_value = approvals
        .as_ref()
        .ok()
        .cloned()
        .unwrap_or_else(|| json!({}));
    let approval_available =
        approvals.is_ok() && approval_value["user_can_approve"].as_bool() != Some(false);
    let url = normalize::text(&mr, "web_url");
    let head = normalize::text(&mr, "sha");
    let mut result = normalize::metadata(&mr);
    result["reviewDecision"] = json!(normalize::review_decision(&approval_value));
    result["comments"] = json!(array(&notes)?
        .iter()
        .filter(|note| ordinary_note(note))
        .map(|note| normalize::note(note, url))
        .collect::<Vec<_>>());
    result["threads"] = json!(array(&threads)?
        .iter()
        .filter(|thread| thread["individual_note"] != true)
        .map(|thread| normalize::discussion(thread, url, head))
        .collect::<Vec<_>>());
    result["files"] = json!(array(&files)?
        .iter()
        .map(normalize::file)
        .collect::<Vec<_>>());
    result["checks"] = json!(array(&checks)?
        .iter()
        .filter(|pipeline| pipeline["sha"].as_str() == Some(head))
        .map(|pipeline| normalize::pipeline(pipeline, &mr, repo))
        .collect::<Result<Vec<_>, _>>()?);
    result["reviews"] = json!(normalize::approvals(&approval_value, &mr));
    result["pageInfo"] = json!({"comments":page_info(array(&notes)?.len(),1),"threads":page_info(array(&threads)?.len(),1),
        "files":page_info(array(&files)?.len(),1),"checks":page_info(array(&checks)?.len(),1),"reviews":{"hasNextPage":false,"endCursor":null}});
    result["diffLimited"] = json!(mr["changes_count"]
        .as_str()
        .is_some_and(|count| count.ends_with('+')));
    let mut snapshot = super::super::snapshot_value(
        repo,
        default_branch,
        Some(result),
        capabilities(&project, approval_available),
    );
    if let Err(error) = approvals {
        snapshot["warnings"] = json!([{"feature":"approvals","message":error.message}]);
    }
    Ok(snapshot)
}

fn ordinary_note(note: &Value) -> bool {
    note["system"] != true
        && (note["type"].is_null() || matches!(note["type"].as_str(), Some("Note")))
}

async fn find_number(
    client: &Client,
    project: &Value,
    branch: &str,
) -> Result<Option<u64>, ServiceError> {
    text(branch, 255, true)?;
    let mut found = None;
    for page in 1..=100 {
        let endpoint = format!(
            "merge_requests?state=opened&scope=all&source_branch={}&per_page=100&page={page}",
            segment(branch)
        );
        let response = client.request("GET", &endpoint, None).await?;
        let rows = array(&response)?;
        for row in rows
            .iter()
            .filter(|row| row["source_project_id"] == project["id"])
        {
            let id = row["iid"].as_u64().ok_or_else(malformed)?;
            if found.is_some_and(|old| old != id) {
                return Err(ServiceError::new(
                    "provider_pr_ambiguous",
                    "Open this merge request by number to choose the correct destination.",
                    false,
                ));
            }
            found = Some(id);
        }
        if rows.len() < 100 {
            return Ok(found);
        }
    }
    Err(unsupported(
        "This branch has too many merge requests to search here. Open the merge request by number.",
    ))
}

pub async fn page(
    client: &Client,
    repo: &ProviderRepository,
    request: &PullRequestPageRequest,
) -> Result<Value, ServiceError> {
    number(request.number)?;
    let page = cursor(&request.cursor)?;
    let mr = trusted_mr(client, repo, request.number).await?;
    let url = normalize::text(&mr, "web_url");
    let head = normalize::text(&mr, "sha");
    let base = format!("merge_requests/{}", request.number);
    if matches!(request.collection, Collection::ThreadComments) {
        let id = request.thread_id.as_deref().ok_or_else(invalid)?;
        discussion_id(id)?;
        let discussion = client
            .request("GET", &format!("{base}/discussions/{}", segment(id)), None)
            .await?;
        if discussion["id"].as_str() != Some(id) {
            return Err(malformed());
        }
        let notes = array(&discussion["notes"])?;
        return Ok(
            json!({"items":if page==1{notes.iter().filter(|note|note["system"]!=true).map(|note|normalize::note(note,url)).collect::<Vec<_>>()}else{vec![]},"pageInfo":{"hasNextPage":false,"endCursor":null}}),
        );
    }
    if matches!(request.collection, Collection::Reviews) {
        let approvals = client
            .request("GET", &format!("{base}/approvals"), None)
            .await?;
        return Ok(
            json!({"items":if page==1{normalize::approvals(&approvals,&mr)}else{vec![]},"pageInfo":{"hasNextPage":false,"endCursor":null}}),
        );
    }
    let suffix = match request.collection {
        Collection::Comments => "notes",
        Collection::Threads => "discussions",
        Collection::Files => "diffs",
        Collection::Checks => "pipelines",
        _ => return Err(invalid()),
    };
    if matches!(request.collection, Collection::Checks) {
        require_head(&mr, request.head_oid.as_deref().ok_or_else(invalid)?)?;
    }
    let mut endpoint = list(&format!("{base}/{suffix}"), page);
    if matches!(request.collection, Collection::Comments) {
        endpoint.push_str("&order_by=created_at&sort=asc");
    }
    let response = client.request("GET", &endpoint, None).await?;
    let rows = array(&response)?;
    let items: Vec<Value> = match request.collection {
        Collection::Comments => rows
            .iter()
            .filter(|row| ordinary_note(row))
            .map(|row| normalize::note(row, url))
            .collect(),
        Collection::Threads => rows
            .iter()
            .filter(|row| row["individual_note"] != true)
            .map(|row| normalize::discussion(row, url, head))
            .collect(),
        Collection::Files => rows.iter().map(normalize::file).collect(),
        Collection::Checks => rows
            .iter()
            .filter(|row| row["sha"].as_str() == Some(head))
            .map(|pipeline| normalize::pipeline(pipeline, &mr, repo))
            .collect::<Result<Vec<_>, _>>()?,
        _ => vec![],
    };
    if matches!(request.collection, Collection::Checks) {
        require_head(&super::support::mr(client, request.number).await?, head)?;
    }
    Ok(json!({"items":items,"pageInfo":page_info(rows.len(),page)}))
}
