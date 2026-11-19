//! Gitea REST v1 lookup and explicit creation, independent of the renderer.
//! Contracts: docs.gitea.com/api/1.24/operations/repo-create-pull-request/.
use serde_json::{json, Value};

use super::super::types::PullRequestAction;
use super::client::Client;
use super::identity::{encode, query, ProviderRepository};
use super::{metadata_capabilities, snapshot_value};
use crate::reliability::ServiceError;

const MAX_PAGES: usize = 20;

pub(super) async fn snapshot(
    client: &Client,
    repo: &ProviderRepository,
    number: Option<u64>,
    branch: &str,
) -> Result<Value, ServiceError> {
    let metadata = client.request("GET", "", None).await?;
    validate_repository(&metadata, repo)?;
    let default = text(&metadata, "default_branch")?.to_owned();
    let explicit = number.is_some();
    let number = match number {
        Some(number) => Some(valid_number(number)?),
        None => find_branch_pull(client, repo, branch).await?,
    };
    let mut capabilities = metadata_capabilities();
    // The supported Gitea create contract has no draft field.
    capabilities["draft"] = json!(false);
    let Some(number) = number else {
        return Ok(snapshot_value(repo, default, None, capabilities));
    };
    let raw = client
        .request("GET", &format!("pulls/{number}"), None)
        .await?;
    let details = normalize(&raw, repo)?;
    if details["number"] != number || (!explicit && !branch_matches(&raw, repo, branch)?) {
        return Err(changed());
    }
    Ok(snapshot_value(repo, default, Some(details), capabilities))
}

pub(super) async fn create(
    client: &Client,
    repo: &ProviderRepository,
    action: &PullRequestAction,
    branch: &str,
) -> Result<Value, ServiceError> {
    let PullRequestAction::Create {
        title,
        body,
        base,
        draft,
        head_oid,
    } = action
    else {
        return Err(super::unsupported());
    };
    let body = create_body(title, body, base, *draft, branch)?;
    super::super::repository::oid(head_oid)?;
    let metadata = client.request("GET", "", None).await?;
    validate_repository(&metadata, repo)?;
    if find_branch_pull(client, repo, branch).await?.is_some() {
        return Err(ServiceError::new(
            "review_exists",
            "A pull request already exists for this branch. Refresh to open it.",
            false,
        ));
    }
    let published = client
        .request("GET", &format!("branches/{}", encode(branch)), None)
        .await
        .map_err(|error| {
            if error.code == "provider_not_found" {
                publish_required()
            } else {
                error
            }
        })?;
    validate_published(&published, branch, head_oid)?;
    let created = client.request("POST", "pulls", Some(body)).await?;
    let normalized = normalize(&created, repo).map_err(|_| unconfirmed())?;
    if normalized["headRefOid"].as_str() != Some(head_oid.as_str())
        || normalized["headRefName"] != branch
        || normalized["baseRefName"].as_str() != Some(base.as_str())
    {
        return Err(unconfirmed());
    }
    Ok(normalized)
}

async fn find_branch_pull(
    client: &Client,
    repo: &ProviderRepository,
    branch: &str,
) -> Result<Option<u64>, ServiceError> {
    validate_branch(branch)?;
    let mut found = None;
    for page in 1..=MAX_PAGES {
        let raw = client.request("GET", &lookup_endpoint(page), None).await?;
        let rows = raw.as_array().ok_or_else(invalid)?;
        // Exhaust an empty page rather than assuming the server's configured page size.
        if rows.is_empty() {
            return Ok(found);
        }
        for row in rows {
            if branch_matches(row, repo, branch)? {
                let number = valid_number(row["number"].as_u64().ok_or_else(invalid)?)?;
                if found.is_some_and(|prior| prior != number) {
                    return Err(ServiceError::new(
                        "review_ambiguous",
                        "More than one pull request uses this branch. Open one by its number.",
                        false,
                    ));
                }
                found = Some(number);
            }
        }
    }
    Err(ServiceError::new(
        "provider_page_limit",
        "There are too many open pull requests to search. Open one by its number.",
        false,
    ))
}

pub(super) fn lookup_endpoint(page: usize) -> String {
    query(
        "pulls",
        &[
            ("state", "open".into()),
            ("sort", "recentupdate".into()),
            ("page", page.to_string()),
            ("limit", "50".into()),
        ],
    )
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
    if draft {
        return Err(super::unsupported());
    }
    if title.trim().is_empty()
        || title.len() > 256
        || body.len() > 65_536
        || title.contains('\0')
        || body.contains('\0')
        || base == head
    {
        return Err(ServiceError::new(
            "invalid_input",
            "Check the pull request details.",
            false,
        ));
    }
    Ok(json!({"title":title,"body":body,"head":head,"base":base}))
}

pub(super) fn normalize(raw: &Value, repo: &ProviderRepository) -> Result<Value, ServiceError> {
    let number = valid_number(raw["number"].as_u64().ok_or_else(invalid)?)?;
    validate_repository(&raw["base"]["repo"], repo)?;
    let title = text(raw, "title")?;
    let head = text(&raw["head"], "ref")?;
    let base = text(&raw["base"], "ref")?;
    let oid = text(&raw["head"], "sha")?;
    super::super::repository::oid(oid)?;
    let state = if raw["merged"].as_bool() == Some(true) {
        "MERGED"
    } else {
        match raw["state"].as_str() {
            Some("open") => "OPEN",
            Some("closed") => "CLOSED",
            _ => return Err(invalid()),
        }
    };
    let mergeable = match raw["mergeable"].as_bool() {
        Some(true) => "MERGEABLE",
        Some(false) => "CONFLICTING",
        None => "UNKNOWN",
    };
    let page = json!({"hasNextPage":false,"endCursor":null});
    Ok(
        json!({"number":number,"title":title,"body":raw["body"].as_str().unwrap_or(""),
        "url":format!("{}/pulls/{number}",repo.web_base.trim_end_matches('/')),
        "state":state,"isDraft":raw["draft"].as_bool().unwrap_or(false),
        "baseRefName":base,"headRefName":head,"headRefOid":oid,"mergeable":mergeable,"reviewDecision":"",
        "comments":[],"reviews":[],"threads":[],"checks":[],"files":[],
        "pageInfo":{"comments":page,"reviews":page,"threads":page,"checks":page,"files":page}}),
    )
}

fn branch_matches(
    raw: &Value,
    repo: &ProviderRepository,
    branch: &str,
) -> Result<bool, ServiceError> {
    let head = text(&raw["head"], "ref")?;
    let repository = text(&raw["head"]["repo"], "full_name")?;
    Ok(head == branch
        && repository.eq_ignore_ascii_case(&format!("{}/{}", repo.owner, repo.repository)))
}
fn validate_repository(raw: &Value, repo: &ProviderRepository) -> Result<(), ServiceError> {
    if text(raw, "full_name")?.eq_ignore_ascii_case(&format!("{}/{}", repo.owner, repo.repository))
    {
        Ok(())
    } else {
        Err(invalid())
    }
}
pub(super) fn validate_published(raw: &Value, head: &str, oid: &str) -> Result<(), ServiceError> {
    if raw["name"] == head && raw.pointer("/commit/id").and_then(Value::as_str) == Some(oid) {
        Ok(())
    } else {
        Err(publish_required())
    }
}
fn publish_required() -> ServiceError {
    ServiceError::new(
        "publish_required",
        "Publish this branch and its latest commits before creating a pull request.",
        false,
    )
}

fn validate_branch(branch: &str) -> Result<(), ServiceError> {
    if branch.len() > 1_024
        || branch.contains("..")
        || branch.contains("@{")
        || branch.contains('\0')
    {
        return Err(ServiceError::new(
            "invalid_input",
            "Check the branch name.",
            false,
        ));
    }
    super::super::super::safe_git_ref(branch).map(|_| ())
}
fn text<'a>(raw: &'a Value, key: &str) -> Result<&'a str, ServiceError> {
    raw[key]
        .as_str()
        .filter(|value| !value.is_empty())
        .ok_or_else(invalid)
}
fn valid_number(number: u64) -> Result<u64, ServiceError> {
    if number > 0 && number <= 9_007_199_254_740_991 {
        Ok(number)
    } else {
        Err(invalid())
    }
}
fn invalid() -> ServiceError {
    ServiceError::new(
        "provider_response_invalid",
        "The review information could not be verified. Refresh and try again.",
        true,
    )
}
fn changed() -> ServiceError {
    ServiceError::new(
        "review_changed",
        "This pull request changed. Refresh before continuing.",
        true,
    )
}
fn unconfirmed() -> ServiceError {
    ServiceError::new(
        "creation_unconfirmed",
        "The pull request may have been created. Refresh before trying again.",
        false,
    )
}
