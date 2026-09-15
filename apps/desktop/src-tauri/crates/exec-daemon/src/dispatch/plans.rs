//! Cloud-backed plan operations.
//!
//! Path validation remains local so untrusted parameters cannot become URL
//! segments. The organization API retains authorization and body policy.

use exec_domain::cloud_api::plans::ingest_ai_review;
use exec_domain::cloud_api::plans::models::CreateBody;
use exec_domain::cloud_api::plans::validation::{
    bounded, invalid_request, mutation_headers, organization_id, plan_id, MAX_BRANCH_BYTES,
    MAX_COMMIT_BYTES, MAX_REMOTE_BYTES, MAX_SLUG_BYTES, MAX_TITLE_BYTES,
};
use exec_domain::cloud_api::{send, Request};
use exec_domain::reliability::ServiceError;
use serde::Deserialize;

use super::super::support::{decode, unsupported};
use crate::dispatch::RequestContext;
use crate::services::Services;

pub(super) fn supports(name: &str) -> bool {
    matches!(
        name,
        "plan_list"
            | "plan_get"
            | "plan_create"
            | "plan_add_comment"
            | "plan_set_comment_state"
            | "plan_set_priority"
            | "plan_start_ai_review"
    )
}

pub(super) fn dispatch(
    services: &Services,
    _context: &RequestContext,
    name: &str,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    match name {
        "plan_list" => list(services, decode(payload)?),
        "plan_get" => get(services, decode(payload)?),
        "plan_create" => create(services, decode(payload)?),
        "plan_add_comment" => add_comment(services, decode(payload)?),
        "plan_set_comment_state" => set_comment_state(services, decode(payload)?),
        "plan_set_priority" => set_priority(services, decode(payload)?),
        "plan_start_ai_review" => start_ai_review(services, decode(payload)?),
        other => Err(unsupported(other)),
    }
}

fn list(services: &Services, args: ListArgs) -> Result<serde_json::Value, ServiceError> {
    let org = organization_id(&args.organization_id)?;
    let query = [
        ("repo", args.repository_id.unwrap_or_default()),
        ("status", args.status.unwrap_or_default()),
        ("cursor", args.cursor.unwrap_or_default()),
        (
            "limit",
            args.limit
                .map(|value| value.to_string())
                .unwrap_or_default(),
        ),
    ];
    send_value(
        services,
        Request::get(&["v1", "organizations", org, "plans"]).with_query(&query),
    )
}

fn get(services: &Services, args: GetArgs) -> Result<serde_json::Value, ServiceError> {
    let org = organization_id(&args.organization_id)?;
    let id = plan_id(&args.plan_id)?;
    send_value(
        services,
        Request::get(&["v1", "organizations", org, "plans", id]),
    )
}

fn create(services: &Services, args: CreateArgs) -> Result<serde_json::Value, ServiceError> {
    let org = organization_id(&args.organization_id)?;
    let id = plan_id(&args.id)?;
    let title = bounded(&args.title, MAX_TITLE_BYTES)?;
    let slug = bounded(&args.slug, MAX_SLUG_BYTES)?;
    if args.canonical_remote.len() > MAX_REMOTE_BYTES
        || args.branch.len() > MAX_BRANCH_BYTES
        || args.base_commit.len() > MAX_COMMIT_BYTES
    {
        return Err(invalid_request());
    }
    let origin = match args.repository_origin.as_str() {
        "remote" | "local" => args.repository_origin.as_str(),
        _ => return Err(invalid_request()),
    };
    send_value(
        services,
        Request::post(
            &["v1", "organizations", org, "plans"],
            CreateBody {
                id,
                canonical_remote: args.canonical_remote.trim(),
                repository_origin: origin,
                repository_name: args.repository_name.trim(),
                title,
                slug,
                branch: args.branch.trim(),
                base_commit: args.base_commit.trim(),
            },
        )?,
    )
}

fn add_comment(
    services: &Services,
    args: AddCommentArgs,
) -> Result<serde_json::Value, ServiceError> {
    let org = organization_id(&args.organization_id)?;
    let id = plan_id(&args.plan_id)?;
    let comment = plan_id(&args.comment_id)?;
    let revision = plan_id(&args.plan_revision_id)?;
    let parent = args.parent_comment_id.as_deref().map(plan_id).transpose()?;
    if args.body.trim().is_empty() {
        return Err(invalid_request());
    }
    let headers = mutation_headers(None, &args.idempotency_key)?;
    send_value(
        services,
        Request::post(
            &["v1", "organizations", org, "plans", id, "comments"],
            serde_json::json!({
                "id": comment,
                "planRevisionId": revision,
                "parentCommentId": parent.unwrap_or(""),
                "anchorSection": args.anchor_section,
                "anchorSelection": args.anchor_selection,
                "body": args.body,
            }),
        )?
        .with_headers(&headers),
    )
}

fn set_comment_state(
    services: &Services,
    args: SetCommentStateArgs,
) -> Result<serde_json::Value, ServiceError> {
    let org = organization_id(&args.organization_id)?;
    let id = plan_id(&args.plan_id)?;
    let comment = plan_id(&args.comment_id)?;
    if !matches!(args.state.as_str(), "open" | "resolved") {
        return Err(invalid_request());
    }
    let headers = mutation_headers(None, &args.idempotency_key)?;
    send_value(
        services,
        Request::patch(
            &["v1", "organizations", org, "plans", id, "comments", comment],
            serde_json::json!({ "state": args.state }),
        )?
        .with_headers(&headers),
    )
}

fn set_priority(
    services: &Services,
    args: SetPriorityArgs,
) -> Result<serde_json::Value, ServiceError> {
    let org = organization_id(&args.organization_id)?;
    let id = plan_id(&args.plan_id)?;
    if !matches!(
        args.priority.as_str(),
        "none" | "low" | "medium" | "high" | "urgent"
    ) || args.expected_version <= 0
    {
        return Err(invalid_request());
    }
    let headers = mutation_headers(Some(args.expected_version), &args.idempotency_key)?;
    send_value(
        services,
        Request::patch(
            &["v1", "organizations", org, "plans", id, "priority"],
            serde_json::json!({ "priority": args.priority }),
        )?
        .with_headers(&headers),
    )
}

fn start_ai_review(
    services: &Services,
    args: StartAiReviewArgs,
) -> Result<serde_json::Value, ServiceError> {
    services.runtime.block_on(ingest_ai_review(
        services.cloud.as_ref(),
        &args.organization_id,
        &args.plan_id,
        &args.run_id,
        &args.plan_revision_id,
        &args.harness_id,
        &args.model_id,
        "running",
        "",
        "",
        &[],
        &args.idempotency_key,
    ))
}

fn send_value(
    services: &Services,
    request: Request<'_>,
) -> Result<serde_json::Value, ServiceError> {
    services
        .runtime
        .block_on(send(services.cloud.as_ref(), request))
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct ListArgs {
    organization_id: String,
    repository_id: Option<String>,
    status: Option<String>,
    cursor: Option<String>,
    limit: Option<u32>,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct GetArgs {
    organization_id: String,
    plan_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct CreateArgs {
    organization_id: String,
    id: String,
    title: String,
    slug: String,
    canonical_remote: String,
    repository_origin: String,
    repository_name: String,
    branch: String,
    base_commit: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct AddCommentArgs {
    organization_id: String,
    plan_id: String,
    comment_id: String,
    plan_revision_id: String,
    parent_comment_id: Option<String>,
    anchor_section: String,
    anchor_selection: String,
    body: String,
    idempotency_key: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct SetCommentStateArgs {
    organization_id: String,
    plan_id: String,
    comment_id: String,
    state: String,
    idempotency_key: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct SetPriorityArgs {
    organization_id: String,
    plan_id: String,
    priority: String,
    expected_version: i64,
    idempotency_key: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct StartAiReviewArgs {
    organization_id: String,
    plan_id: String,
    run_id: String,
    plan_revision_id: String,
    harness_id: String,
    model_id: String,
    idempotency_key: String,
}
