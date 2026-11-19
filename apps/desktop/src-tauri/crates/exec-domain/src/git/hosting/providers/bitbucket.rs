//! Bitbucket Cloud REST 2.0 review metadata and explicit creation.
//! Contract: developer.atlassian.com/cloud/bitbucket/rest/api-group-pullrequests/.
use serde_json::{json, Value};

use super::client::Client;
use super::identity::{encode, query, Provider, ProviderRepository};
use super::lookup_support::{
    ambiguous, invalid, publish_required, safe_link, unconfirmed, valid_number, validate_branch,
};
use super::{metadata_capabilities, snapshot_value};
use crate::reliability::ServiceError;

pub(super) fn lookup_endpoint(
    canonical_repository: &str,
    branch: &str,
) -> Result<String, ServiceError> {
    validate_branch(branch)?;
    let quoted = serde_json::to_string(branch).map_err(|_| invalid())?;
    let source = serde_json::to_string(canonical_repository).map_err(|_| invalid())?;
    Ok(query(
        "pullrequests",
        &[
            (
                "q",
                format!("source.branch.name={quoted} AND source.repository.full_name={source}"),
            ),
            ("state", "OPEN".into()),
            ("sort", "-updated_on".into()),
            ("pagelen", "2".into()),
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
        || title.len() > 256
        || body.len() > 65_536
        || title.contains('\0')
        || body.contains('\0')
        || base == head
    {
        return Err(invalid());
    }
    Ok(
        json!({"title":title,"description":body,"draft":draft,"source":{"branch":{"name":head}},"destination":{"branch":{"name":base}},"close_source_branch":false}),
    )
}

pub(super) async fn snapshot(
    client: &Client,
    repo: &ProviderRepository,
    branch: &str,
    number: Option<u64>,
) -> Result<Value, ServiceError> {
    if let Some(number) = number {
        valid_number(number)?;
    } else {
        validate_branch(branch)?;
    }
    let metadata = client.request("GET", "", None).await?;
    validate_repository(&metadata, repo)?;
    let canonical = metadata["full_name"].as_str().ok_or_else(invalid)?;
    let default = metadata
        .pointer("/mainbranch/name")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned();
    let number = if let Some(number) = number {
        Some(valid_number(number)?)
    } else {
        let rows = client
            .request("GET", &lookup_endpoint(canonical, branch)?, None)
            .await?;
        let values = rows["values"].as_array().ok_or_else(invalid)?;
        if values.len() > 1 {
            return Err(ambiguous());
        }
        if let Some(value) = values.first() {
            if value.pointer("/source/branch/name").and_then(Value::as_str) != Some(branch) {
                return Err(invalid());
            }
            Some(valid_number(value["id"].as_u64().ok_or_else(invalid)?)?)
        } else {
            None
        }
    };
    let mut capabilities = metadata_capabilities();
    capabilities["checks"] = json!(true);
    let Some(number) = number else {
        return Ok(snapshot_value(repo, default, None, capabilities));
    };
    let path = format!("pullrequests/{number}");
    let raw = client.request("GET", &path, None).await?;
    let mut details = normalize(&raw, repo)?;
    if details["number"] != number {
        return Err(invalid());
    }
    details["checks"] = json!(
        load_checks(
            client,
            repo,
            details["headRefOid"].as_str().ok_or_else(invalid)?
        )
        .await?
    );
    let current = client.request("GET", &path, None).await?;
    if current.pointer("/source/commit/hash") != raw.pointer("/source/commit/hash") {
        return Err(changed());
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
    let body = create_body(title, body, base, draft, head)?;
    super::super::repository::oid(head_oid)?;
    let metadata = client.request("GET", "", None).await?;
    validate_repository(&metadata, repo)?;
    let canonical = metadata["full_name"].as_str().ok_or_else(invalid)?;
    let existing = client
        .request("GET", &lookup_endpoint(canonical, head)?, None)
        .await?;
    if !existing["values"]
        .as_array()
        .ok_or_else(invalid)?
        .is_empty()
    {
        return Err(ServiceError::new(
            "review_exists",
            "A pull request already exists for this branch. Refresh to open it.",
            false,
        ));
    }
    let published = client
        .request("GET", &format!("refs/branches/{}", encode(head)), None)
        .await
        .map_err(|error| {
            if error.code == "provider_not_found" {
                publish_required()
            } else {
                error
            }
        })?;
    validate_published(&published, head, head_oid)?;
    let created = client.request("POST", "pullrequests", Some(body)).await?;
    let normalized = normalize(&created, repo).map_err(|_| unconfirmed())?;
    if normalized["headRefOid"] != head_oid
        || normalized["headRefName"] != head
        || normalized["baseRefName"] != base
        || created["draft"].as_bool() != Some(draft)
    {
        return Err(unconfirmed());
    }
    Ok(normalized)
}

pub(super) fn normalize(raw: &Value, repo: &ProviderRepository) -> Result<Value, ServiceError> {
    let number = valid_number(raw["id"].as_u64().ok_or_else(invalid)?)?;
    validate_repository(&raw["destination"]["repository"], repo)?;
    let title = raw["title"]
        .as_str()
        .filter(|v| !v.is_empty())
        .ok_or_else(invalid)?;
    let head = raw
        .pointer("/source/branch/name")
        .and_then(Value::as_str)
        .ok_or_else(invalid)?;
    let base = raw
        .pointer("/destination/branch/name")
        .and_then(Value::as_str)
        .ok_or_else(invalid)?;
    let oid = raw
        .pointer("/source/commit/hash")
        .and_then(Value::as_str)
        .ok_or_else(invalid)?;
    super::super::repository::oid(oid)?;
    let state = match raw["state"].as_str() {
        Some("OPEN") => "OPEN",
        Some("MERGED") => "MERGED",
        Some("DECLINED" | "SUPERSEDED") => "CLOSED",
        _ => "UNKNOWN",
    };
    let page = json!({"hasNextPage":false,"endCursor":null});
    Ok(
        json!({"number":number,"title":title,"body":raw["description"].as_str().unwrap_or(""),"url":format!("{}/pull-requests/{number}",repo.web_base.trim_end_matches('/')),
        "state":state,"isDraft":raw["draft"].as_bool().unwrap_or(false),"baseRefName":base,"headRefName":head,"headRefOid":oid,"mergeable":"UNKNOWN","reviewDecision":"",
        "comments":[],"reviews":[],"threads":[],"checks":[],"files":[],"pageInfo":{"comments":page,"reviews":page,"threads":page,"checks":page,"files":page}}),
    )
}

pub(super) fn validate_published(raw: &Value, head: &str, oid: &str) -> Result<(), ServiceError> {
    if raw["name"] != head || raw.pointer("/target/hash").and_then(Value::as_str) != Some(oid) {
        return Err(publish_required());
    }
    Ok(())
}

async fn load_checks(
    client: &Client,
    repo: &ProviderRepository,
    oid: &str,
) -> Result<Vec<Value>, ServiceError> {
    let path = format!("commit/{oid}/statuses");
    let mut endpoint = query(&path, &[("pagelen", "100".into())]);
    let mut checks = Vec::new();
    for _ in 0..20 {
        let page = client.request("GET", &endpoint, None).await?;
        for status in page["values"].as_array().ok_or_else(invalid)? {
            if checks.len() >= 2_000 {
                return Err(invalid());
            }
            let (state, conclusion) = match status["state"].as_str() {
                Some("INPROGRESS" | "PENDING") => ("in_progress", ""),
                Some("SUCCESSFUL") => ("completed", "success"),
                Some("FAILED" | "ERROR") => ("completed", "failure"),
                Some("STOPPED") => ("completed", "cancelled"),
                _ => ("completed", "neutral"),
            };
            checks.push(json!({"id":status["key"].as_str().unwrap_or(""),"name":status["name"].as_str().or_else(|| status["key"].as_str()).unwrap_or("Build status"),"status":state,"conclusion":conclusion,"detailsUrl":safe_link(status["url"].as_str().unwrap_or(""))}));
        }
        let Some(next) = page["next"].as_str() else {
            return Ok(checks);
        };
        let next = url::Url::parse(next).map_err(|_| invalid())?;
        let base = url::Url::parse(&repo.api_base).map_err(|_| invalid())?;
        if next.origin() != base.origin()
            || next.path() != format!("{}{path}", base.path())
            || !next.username().is_empty()
            || next.password().is_some()
            || next.fragment().is_some()
        {
            return Err(invalid());
        }
        endpoint = format!("{path}?{}", next.query().unwrap_or(""));
    }
    Err(ServiceError::new(
        "provider_page_limit",
        "This pull request has too many checks to load. Open it on Bitbucket to see all checks.",
        false,
    ))
}

pub(super) fn validate_repository(
    raw: &Value,
    repo: &ProviderRepository,
) -> Result<(), ServiceError> {
    if repo.provider != Provider::Bitbucket
        || !raw["full_name"].as_str().is_some_and(|name| {
            name.eq_ignore_ascii_case(&format!("{}/{}", repo.owner, repo.repository))
        })
    {
        return Err(invalid());
    }
    Ok(())
}

fn changed() -> ServiceError {
    ServiceError::new(
        "review_changed",
        "This pull request has new commits. Refresh before continuing.",
        true,
    )
}
