//! Typed cadence-plan calls and the finite Tauri commands that expose them.
//!
//! These are thin adapters over the one bounded cloud client. They implement no
//! authorization and no persistence: the Go API is the only policy boundary, and
//! disk (`.exec/`, git) is the only content truth. React calls the read/create
//! commands; the disk projector and watcher call the internal `confirm_plan` and
//! `observe_task` helpers after they have already written or read the files.
//!
//! Every identifier that becomes a URL path segment is validated here so an
//! obviously malformed id never costs a round trip and can never escape the host.

use serde::{Deserialize, Serialize};
use tauri::AppHandle;

use super::{send, Request};
use crate::reliability::ServiceError;

const MAX_IDENTIFIER_BYTES: usize = 128;
const MAX_TITLE_BYTES: usize = 200;
const MAX_SLUG_BYTES: usize = 200;
const MAX_REMOTE_BYTES: usize = 2048;
const MAX_BRANCH_BYTES: usize = 512;
const MAX_COMMIT_BYTES: usize = 64;

fn invalid_request() -> ServiceError {
    ServiceError::new(
        "invalid_request",
        "That plan action could not be completed.",
        false,
    )
}

/// Validate an organization id before it becomes a path segment.
fn organization_id(value: &str) -> Result<&str, ServiceError> {
    let valid = value.len() <= MAX_IDENTIFIER_BYTES
        && value.starts_with("org_")
        && value.len() > 4
        && value[4..].chars().all(|c| c.is_ascii_alphanumeric());
    valid.then_some(value).ok_or_else(invalid_request)
}

/// Validate a client-reserved plan id: a safe, bounded, non-empty token.
fn plan_id(value: &str) -> Result<&str, ServiceError> {
    let valid = !value.is_empty()
        && value.len() <= MAX_IDENTIFIER_BYTES
        && value
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-');
    valid.then_some(value).ok_or_else(invalid_request)
}

fn bounded(value: &str, limit: usize) -> Result<&str, ServiceError> {
    (!value.trim().is_empty() && value.len() <= limit)
        .then_some(value)
        .ok_or_else(invalid_request)
}

// --- React-facing read/create commands --------------------------------------

/// List the organization's plans (the Artifacts index), cursor-paginated.
#[tauri::command(rename_all = "snake_case")]
pub async fn plan_list(
    app: AppHandle,
    organization_id: String,
    repository_id: Option<String>,
    status: Option<String>,
    cursor: Option<String>,
    limit: Option<u32>,
) -> Result<serde_json::Value, ServiceError> {
    let org = self::organization_id(&organization_id)?;
    let query = [
        ("repo", repository_id.unwrap_or_default()),
        ("status", status.unwrap_or_default()),
        ("cursor", cursor.unwrap_or_default()),
        ("limit", limit.map(|n| n.to_string()).unwrap_or_default()),
    ];
    send(
        &app,
        Request::get(&["v1", "organizations", org, "plans"]).with_query(&query),
    )
    .await
}

/// Fetch one plan with its checklist.
#[tauri::command(rename_all = "snake_case")]
pub async fn plan_get(
    app: AppHandle,
    organization_id: String,
    plan_id: String,
) -> Result<serde_json::Value, ServiceError> {
    let org = self::organization_id(&organization_id)?;
    let id = self::plan_id(&plan_id)?;
    send(
        &app,
        Request::get(&["v1", "organizations", org, "plans", id]),
    )
    .await
}

/// Portable plan-creation payload. The id is client-reserved so a retried create
/// returns the same plan instead of duplicating it.
#[derive(Debug, Serialize)]
struct CreateBody<'a> {
    id: &'a str,
    #[serde(rename = "canonicalRemote")]
    canonical_remote: &'a str,
    #[serde(rename = "repositoryOrigin")]
    repository_origin: &'a str,
    #[serde(rename = "repositoryName")]
    repository_name: &'a str,
    title: &'a str,
    slug: &'a str,
    branch: &'a str,
    #[serde(rename = "baseCommit")]
    base_commit: &'a str,
}

/// Create a plan (or return the existing plan for a re-sent client id).
#[allow(clippy::too_many_arguments)]
#[tauri::command(rename_all = "snake_case")]
pub async fn plan_create(
    app: AppHandle,
    organization_id: String,
    id: String,
    title: String,
    slug: String,
    canonical_remote: String,
    repository_origin: String,
    repository_name: String,
    branch: String,
    base_commit: String,
) -> Result<serde_json::Value, ServiceError> {
    let org = self::organization_id(&organization_id)?;
    let id = self::plan_id(&id)?;
    let title = bounded(&title, MAX_TITLE_BYTES)?;
    let slug = bounded(&slug, MAX_SLUG_BYTES)?;
    if canonical_remote.len() > MAX_REMOTE_BYTES
        || branch.len() > MAX_BRANCH_BYTES
        || base_commit.len() > MAX_COMMIT_BYTES
    {
        return Err(invalid_request());
    }
    let origin = match repository_origin.as_str() {
        "remote" | "local" => repository_origin.as_str(),
        _ => return Err(invalid_request()),
    };
    send(
        &app,
        Request::post(
            &["v1", "organizations", org, "plans"],
            CreateBody {
                id,
                canonical_remote: canonical_remote.trim(),
                repository_origin: origin,
                repository_name: repository_name.trim(),
                title,
                slug,
                branch: branch.trim(),
                base_commit: base_commit.trim(),
            },
        )?,
    )
    .await
}

fn mutation_headers(
    expected_version: Option<i64>,
    idempotency_key: &str,
) -> Result<Vec<(&'static str, String)>, ServiceError> {
    let key = bounded(idempotency_key, MAX_IDENTIFIER_BYTES)?;
    let mut headers = vec![("Idempotency-Key", key.to_string())];
    if let Some(version) = expected_version {
        if version <= 0 {
            return Err(invalid_request());
        }
        headers.push(("If-Match", version.to_string()));
    }
    Ok(headers)
}

/// Record a comment, or a reply to one, on a plan's confirmed revision.
///
/// Bodies and quoted selections are deliberately unbounded here. The API owns
/// that policy - one request ceiling, which answers with its own message - and
/// duplicating a limit in the shell is how the two drift into disagreeing about
/// what a person is allowed to write. What this layer owns is path safety:
/// every id that becomes a URL segment is validated first.
#[tauri::command(rename_all = "snake_case")]
#[allow(clippy::too_many_arguments)]
pub async fn plan_add_comment(
    app: AppHandle,
    organization_id: String,
    plan_id: String,
    comment_id: String,
    plan_revision_id: String,
    parent_comment_id: Option<String>,
    anchor_section: String,
    anchor_selection: String,
    body: String,
    idempotency_key: String,
) -> Result<serde_json::Value, ServiceError> {
    let org = self::organization_id(&organization_id)?;
    let id = self::plan_id(&plan_id)?;
    let comment = self::plan_id(&comment_id)?;
    let revision = self::plan_id(&plan_revision_id)?;
    let parent = match parent_comment_id.as_deref() {
        Some(value) => Some(self::plan_id(value)?),
        None => None,
    };
    if body.trim().is_empty() {
        return Err(invalid_request());
    }
    let headers = mutation_headers(None, &idempotency_key)?;
    send(
        &app,
        Request::post(
            &["v1", "organizations", org, "plans", id, "comments"],
            serde_json::json!({
                "id": comment,
                "planRevisionId": revision,
                "parentCommentId": parent.unwrap_or(""),
                "anchorSection": anchor_section,
                "anchorSelection": anchor_selection,
                "body": body,
            }),
        )?
        .with_headers(&headers),
    )
    .await
}

/// Resolve or reopen one comment thread.
#[tauri::command(rename_all = "snake_case")]
pub async fn plan_set_comment_state(
    app: AppHandle,
    organization_id: String,
    plan_id: String,
    comment_id: String,
    state: String,
    idempotency_key: String,
) -> Result<serde_json::Value, ServiceError> {
    let org = self::organization_id(&organization_id)?;
    let id = self::plan_id(&plan_id)?;
    let comment = self::plan_id(&comment_id)?;
    if !matches!(state.as_str(), "open" | "resolved") {
        return Err(invalid_request());
    }
    let headers = mutation_headers(None, &idempotency_key)?;
    send(
        &app,
        Request::patch(
            &["v1", "organizations", org, "plans", id, "comments", comment],
            serde_json::json!({ "state": state }),
        )?
        .with_headers(&headers),
    )
    .await
}

/// Persist a plan's user-selected Kanban priority under the standard version
/// and idempotency contract. The API returns its authoritative refreshed detail.
#[tauri::command(rename_all = "snake_case")]
pub async fn plan_set_priority(
    app: AppHandle,
    organization_id: String,
    plan_id: String,
    priority: String,
    expected_version: i64,
    idempotency_key: String,
) -> Result<serde_json::Value, ServiceError> {
    let org = self::organization_id(&organization_id)?;
    let id = self::plan_id(&plan_id)?;
    if !matches!(
        priority.as_str(),
        "none" | "low" | "medium" | "high" | "urgent"
    ) || expected_version <= 0
    {
        return Err(invalid_request());
    }
    let headers = mutation_headers(Some(expected_version), &idempotency_key)?;
    send(
        &app,
        Request::patch(
            &["v1", "organizations", org, "plans", id, "priority"],
            serde_json::json!({"priority": priority}),
        )?
        .with_headers(&headers),
    )
    .await
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AIReviewCommentPayload {
    pub id: String,
    pub section: String,
    pub selection: String,
    pub severity: String,
    pub body: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub suggested_fix: String,
}

/// One ordered reviewer inside a submission.
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AIReviewBatchReviewer {
    pub run_id: String,
    pub harness_id: String,
    pub model_id: String,
}

/// Admit one review submission of one to three reviewers.
///
/// The batch id is the idempotency key, so a retry after a lost response
/// returns the existing batch instead of charging every provider a second time.
/// The service assigns each run's comment allotment; the coordinator never
/// proposes one, because the ceiling belongs to the domain that stores comments.
pub async fn start_ai_review_batch(
    app: &AppHandle,
    organization_id: &str,
    plan_id: &str,
    batch_id: &str,
    plan_revision_id: &str,
    reviewers: &[AIReviewBatchReviewer],
) -> Result<serde_json::Value, ServiceError> {
    let org = self::organization_id(organization_id)?;
    let id = self::plan_id(plan_id)?;
    let batch = self::plan_id(batch_id)?;
    let revision = self::plan_id(plan_revision_id)?;
    for reviewer in reviewers {
        self::plan_id(&reviewer.run_id)?;
        bounded(&reviewer.harness_id, MAX_IDENTIFIER_BYTES)?;
        bounded(&reviewer.model_id, 256)?;
    }
    let headers = mutation_headers(None, batch)?;
    send(
        app,
        Request::post(
            &["v1", "organizations", org, "plans", id, "ai-review-batches"],
            serde_json::json!({
                "batchId": batch,
                "planRevisionId": revision,
                "reviewers": reviewers,
            }),
        )?
        .with_headers(&headers),
    )
    .await
}

/// Record that a harness session was admitted for one already-queued run.
///
/// This is a compare-and-set on the service side, so a run that Stop or a
/// timeout settled while admission was in flight stays settled and this call
/// reports a refusal rather than resurrecting it.
pub async fn mark_ai_review_run_running(
    app: &AppHandle,
    organization_id: &str,
    plan_id: &str,
    run_id: &str,
) -> Result<serde_json::Value, ServiceError> {
    let org = self::organization_id(organization_id)?;
    let id = self::plan_id(plan_id)?;
    let run = self::plan_id(run_id)?;
    let headers = mutation_headers(None, run)?;
    send(
        app,
        Request::post(
            &[
                "v1",
                "organizations",
                org,
                "plans",
                id,
                "ai-reviews",
                run,
                "start",
            ],
            serde_json::Value::Null,
        )?
        .with_headers(&headers),
    )
    .await
}

#[allow(clippy::too_many_arguments)]
pub async fn ingest_ai_review(
    app: &AppHandle,
    organization_id: &str,
    plan_id: &str,
    run_id: &str,
    plan_revision_id: &str,
    harness_id: &str,
    model_id: &str,
    state: &str,
    reason_code: &str,
    verdict: &str,
    comments: &[AIReviewCommentPayload],
    idempotency_key: &str,
) -> Result<serde_json::Value, ServiceError> {
    let org = self::organization_id(organization_id)?;
    let id = self::plan_id(plan_id)?;
    let run = self::plan_id(run_id)?;
    let revision = self::plan_id(plan_revision_id)?;
    bounded(harness_id, MAX_IDENTIFIER_BYTES)?;
    bounded(model_id, 256)?;
    let headers = mutation_headers(None, idempotency_key)?;
    send(
        app,
        Request::post(
            &["v1", "organizations", org, "plans", id, "ai-reviews"],
            serde_json::json!({
                "runId": run,
                "planRevisionId": revision,
                "harnessId": harness_id,
                "modelId": model_id,
                "state": state,
                "reasonCode": reason_code,
                "verdict": verdict,
                "comments": comments,
            }),
        )?
        .with_headers(&headers),
    )
    .await
}

#[tauri::command(rename_all = "snake_case")]
#[allow(clippy::too_many_arguments)]
pub async fn plan_start_ai_review(
    app: AppHandle,
    organization_id: String,
    plan_id: String,
    run_id: String,
    plan_revision_id: String,
    harness_id: String,
    model_id: String,
    idempotency_key: String,
) -> Result<serde_json::Value, ServiceError> {
    ingest_ai_review(
        &app,
        &organization_id,
        &plan_id,
        &run_id,
        &plan_revision_id,
        &harness_id,
        &model_id,
        "running",
        "",
        "",
        &[],
        &idempotency_key,
    )
    .await
}

// --- internal helpers for the disk projector (T5) and watcher (T6) -----------

/// Index a snapshot the projector already published to disk. Idempotent by
/// `plan_revision_id`, so a retry after a failed index never duplicates rows.
pub async fn confirm_plan(
    app: &AppHandle,
    organization_id: &str,
    plan_id: &str,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    let org = self::organization_id(organization_id)?;
    let id = self::plan_id(plan_id)?;
    send(
        app,
        Request::post(
            &["v1", "organizations", org, "plans", id, "confirm"],
            payload,
        )?,
    )
    .await
}

/// Ingest one id-keyed task transition read from the mutable progress area.
pub async fn observe_task(
    app: &AppHandle,
    organization_id: &str,
    plan_id: &str,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    let org = self::organization_id(organization_id)?;
    let id = self::plan_id(plan_id)?;
    send(
        app,
        Request::post(
            &["v1", "organizations", org, "plans", id, "observe"],
            payload,
        )?,
    )
    .await
}
