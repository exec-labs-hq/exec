//! Azure DevOps Services Git REST 7.1 review metadata and explicit creation.
use serde_json::{json, Value};

use super::client::Client;
use super::identity::{encode, query, Provider, ProviderRepository};
use super::lookup_support::{ambiguous, invalid, safe_link, unconfirmed, validate_branch};
use super::{metadata_capabilities, snapshot_value};
use crate::reliability::ServiceError;

#[cfg(test)]
#[path = "azure_review_regressions.rs"]
mod review_regressions;

#[path = "azure_published_head.rs"]
mod published_head;

pub(super) fn lookup_endpoint(branch: &str) -> Result<String, ServiceError> {
    validate_branch(branch)?;
    Ok(query(
        "pullrequests",
        &[
            (
                "searchCriteria.sourceRefName",
                format!("refs/heads/{branch}"),
            ),
            ("searchCriteria.status", "active".into()),
            ("$top", "2".into()),
            ("api-version", "7.1".into()),
        ],
    ))
}

pub(super) fn create_body(
    title: &str,
    body: &str,
    base: &str,
    draft: bool,
    head: &str,
) -> Result<Value, ServiceError> {
    validate_branch(base)?;
    validate_branch(head)?;
    if title.trim().is_empty()
        || title.len() > 400
        || body.len() > 65_536
        || title.contains('\0')
        || body.contains('\0')
        || base == head
    {
        return Err(invalid());
    }
    Ok(
        json!({"title":title,"description":body,"sourceRefName":format!("refs/heads/{head}"),"targetRefName":format!("refs/heads/{base}"),"isDraft":draft}),
    )
}

pub(super) async fn snapshot(
    client: &Client,
    repo: &ProviderRepository,
    branch: &str,
    number: Option<u64>,
) -> Result<Value, ServiceError> {
    if let Some(number) = number {
        super::super::repository::number(number)?;
    } else {
        validate_branch(branch)?;
    }
    let metadata = client.request("GET", "?api-version=7.1", None).await?;
    validate_repository(&metadata, repo)?;
    let default = metadata["defaultBranch"].as_str().unwrap_or("");
    let default = default
        .strip_prefix("refs/heads/")
        .unwrap_or(default)
        .to_owned();
    let number = if let Some(number) = number {
        Some(super::super::repository::number(number)?)
    } else {
        let endpoint = format!(
            "{}&searchCriteria.sourceRepositoryId={}",
            lookup_endpoint(branch)?,
            encode(metadata["id"].as_str().ok_or_else(invalid)?)
        );
        let page = client.request("GET", &endpoint, None).await?;
        let values = page["value"].as_array().ok_or_else(invalid)?;
        if values.len() > 1 {
            return Err(ambiguous());
        }
        if let Some(raw) = values.first() {
            if raw["sourceRefName"] != format!("refs/heads/{branch}") {
                return Err(invalid());
            }
            Some(super::super::repository::number(
                raw["pullRequestId"].as_u64().ok_or_else(invalid)?,
            )?)
        } else {
            None
        }
    };
    let mut capabilities = metadata_capabilities();
    capabilities["checks"] = json!(true);
    let Some(number) = number else {
        return Ok(snapshot_value(repo, default, None, capabilities));
    };
    let endpoint = format!("pullrequests/{number}?api-version=7.1");
    // Azure's list endpoint truncates descriptions; the detail endpoint does not.
    let raw = client.request("GET", &endpoint, None).await?;
    let mut details = normalize(&raw, repo)?;
    if details["number"] != number {
        return Err(invalid());
    }
    details["checks"] = json!(
        load_checks(
            client,
            number,
            details["headRefOid"].as_str().ok_or_else(invalid)?
        )
        .await?
    );
    let current = client.request("GET", &endpoint, None).await?;
    if current["lastMergeSourceCommit"] != raw["lastMergeSourceCommit"] {
        return Err(ServiceError::new(
            "review_changed",
            "This pull request has new commits. Refresh before continuing.",
            true,
        ));
    }
    Ok(snapshot_value(repo, default, Some(details), capabilities))
}

#[allow(clippy::too_many_arguments)]
pub(super) async fn create(
    client: &Client,
    repo: &ProviderRepository,
    title: &str,
    body: &str,
    base: &str,
    draft: bool,
    head: &str,
    head_oid: &str,
) -> Result<Value, ServiceError> {
    let payload = create_body(title, body, base, draft, head)?;
    super::super::repository::oid(head_oid)?;
    let metadata = client.request("GET", "?api-version=7.1", None).await?;
    validate_repository(&metadata, repo)?;
    let lookup = format!(
        "{}&searchCriteria.sourceRepositoryId={}",
        lookup_endpoint(head)?,
        encode(metadata["id"].as_str().ok_or_else(invalid)?)
    );
    let existing = client.request("GET", &lookup, None).await?;
    if !existing["value"].as_array().ok_or_else(invalid)?.is_empty() {
        return Err(ServiceError::new(
            "review_exists",
            "A pull request already exists for this branch. Refresh to open it.",
            false,
        ));
    }
    published_head::ensure(client, head, head_oid).await?;
    let created = client
        .request("POST", "pullrequests?api-version=7.1", Some(payload))
        .await?;
    let normalized = normalize(&created, repo).map_err(|_| unconfirmed())?;
    if normalized["headRefOid"] != head_oid
        || normalized["headRefName"] != head
        || normalized["baseRefName"] != base
        || created["isDraft"].as_bool() != Some(draft)
    {
        return Err(unconfirmed());
    }
    Ok(normalized)
}

pub(super) fn normalize(raw: &Value, repo: &ProviderRepository) -> Result<Value, ServiceError> {
    let number =
        super::super::repository::number(raw["pullRequestId"].as_u64().ok_or_else(invalid)?)?;
    validate_repository(&raw["repository"], repo)?;
    let title = raw["title"]
        .as_str()
        .filter(|v| !v.is_empty())
        .ok_or_else(invalid)?;
    let head = raw["sourceRefName"]
        .as_str()
        .and_then(|name| name.strip_prefix("refs/heads/"))
        .ok_or_else(invalid)?;
    let base = raw["targetRefName"]
        .as_str()
        .and_then(|name| name.strip_prefix("refs/heads/"))
        .ok_or_else(invalid)?;
    let oid = raw
        .pointer("/lastMergeSourceCommit/commitId")
        .and_then(Value::as_str)
        .ok_or_else(invalid)?;
    super::super::repository::oid(oid)?;
    let state = match raw["status"].as_str() {
        Some("active") => "OPEN",
        Some("completed") => "MERGED",
        Some("abandoned") => "CLOSED",
        _ => "UNKNOWN",
    };
    let mergeable = match raw["mergeStatus"].as_str() {
        Some("succeeded") => "MERGEABLE",
        Some("conflicts") => "CONFLICTING",
        _ => "UNKNOWN",
    };
    let page = json!({"hasNextPage":false,"endCursor":null});
    Ok(
        json!({"number":number,"title":title,"body":raw["description"].as_str().unwrap_or(""),"url":format!("{}/pullrequest/{number}",repo.web_base.trim_end_matches('/')),
        "state":state,"isDraft":raw["isDraft"].as_bool().unwrap_or(false),"baseRefName":base,"headRefName":head,"headRefOid":oid,"mergeable":mergeable,"reviewDecision":"",
        "comments":[],"reviews":[],"threads":[],"checks":[],"files":[],"pageInfo":{"comments":page,"reviews":page,"threads":page,"checks":page,"files":page}}),
    )
}

pub(super) fn validate_published(raw: &Value, head: &str, oid: &str) -> Result<(), ServiceError> {
    published_head::validate(raw, head, oid)
}

async fn load_checks(client: &Client, number: u64, oid: &str) -> Result<Vec<Value>, ServiceError> {
    let iterations = client
        .request(
            "GET",
            &format!("pullrequests/{number}/iterations?api-version=7.1"),
            None,
        )
        .await?;
    let iterations = iterations["value"].as_array().ok_or_else(invalid)?;
    if iterations.len() > 2_000 {
        return Err(invalid());
    }
    let iteration = iterations
        .iter()
        .filter(|value| {
            value
                .pointer("/sourceRefCommit/commitId")
                .and_then(Value::as_str)
                == Some(oid)
        })
        .filter_map(|value| value["id"].as_u64())
        .max();
    let statuses = client
        .request(
            "GET",
            &format!("pullrequests/{number}/statuses?api-version=7.1"),
            None,
        )
        .await?;
    let statuses = statuses["value"].as_array().ok_or_else(invalid)?;
    if statuses.len() > 2_000 {
        return Err(invalid());
    }
    Ok(statuses.iter().filter(|value| value["iterationId"].is_null() || iteration.is_some_and(|id| value["iterationId"].as_u64() == Some(id))).map(|value| {
        let (state, conclusion) = match value["state"].as_str() {
            Some("pending") => ("in_progress", ""), Some("succeeded") => ("completed", "success"), Some("failed" | "error") => ("completed", "failure"), Some("notApplicable") => ("completed", "skipped"), _ => ("completed", "neutral"),
        };
        json!({"id":value["id"].to_string(),"name":value.pointer("/context/name").and_then(Value::as_str).unwrap_or("Build status"),"status":state,"conclusion":conclusion,"detailsUrl":safe_link(value["targetUrl"].as_str().unwrap_or(""))})
    }).collect())
}

pub(super) fn validate_repository(
    raw: &Value,
    repo: &ProviderRepository,
) -> Result<(), ServiceError> {
    if repo.provider != Provider::AzureDevops
        || repo.organization.as_deref() != Some(repo.owner.as_str())
    {
        return Err(invalid());
    }
    let matches = |value: &Value, expected: &str| {
        value
            .as_str()
            .is_some_and(|value| value.eq_ignore_ascii_case(expected))
    };
    if !(matches(&raw["name"], &repo.repository) || matches(&raw["id"], &repo.repository))
        || repo.project.as_ref().is_some_and(|project| {
            !(matches(&raw["project"]["name"], project) || matches(&raw["project"]["id"], project))
        })
    {
        return Err(invalid());
    }
    Ok(())
}
