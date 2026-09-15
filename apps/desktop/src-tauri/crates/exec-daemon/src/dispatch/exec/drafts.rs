use exec_domain::exec::{
    digest_hex, disk_error, valid_bounded_id, valid_slug, write_plan_notes, write_revision,
    PreparedDoc, WorkingPlanReadResult, WorkingPlanResult, MAX_BODY_BYTES,
};
use exec_domain::reliability::ServiceError;
use serde::Deserialize;

use super::super::support::to_json;
use super::common::{authorized_root, internal, invalid_request};
use crate::services::Services;

pub(super) fn read(
    services: &Services,
    user_id: String,
    args: PlanArgs,
) -> Result<serde_json::Value, ServiceError> {
    if args.plan_id.trim().is_empty() {
        return Err(invalid_request());
    }
    let draft = services
        .store
        .plan_draft(&user_id, &args.plan_id)
        .map_err(internal)?;
    to_json(&WorkingPlanReadResult {
        body: draft.as_ref().map(|draft| draft.body.clone()),
        digest: draft.map(|draft| draft.digest),
    })
}

pub(super) fn write(
    services: &Services,
    user_id: String,
    args: WritePlanArgs,
) -> Result<serde_json::Value, ServiceError> {
    if args.plan_id.trim().is_empty() || args.body.len() > MAX_BODY_BYTES {
        return Err(invalid_request());
    }
    let digest = digest_hex(args.body.as_bytes());
    services
        .store
        .save_plan_draft(
            &user_id,
            &args.plan_id,
            &args.body,
            &digest,
            args.expected_digest.as_deref(),
        )
        .map_err(|error| {
            if error == "plan draft conflict" {
                ServiceError::new(
                    "conflict",
                    "This plan changed. Review the latest version before saving.",
                    false,
                )
            } else {
                ServiceError::internal()
            }
        })?;
    to_json(&WorkingPlanResult { digest })
}

pub(super) fn write_notes(
    services: &Services,
    user_id: String,
    args: WorktreeTextArgs,
) -> Result<serde_json::Value, ServiceError> {
    if !valid_slug(&args.slug) {
        return Err(invalid_request());
    }
    let root = authorized_root(services, args.worktree_path, user_id)?;
    write_plan_notes(&root, &args.slug, &args.body)?;
    to_json(&())
}

pub(super) fn materialize_snapshot(
    services: &Services,
    user_id: String,
    args: MaterializeSnapshotArgs,
) -> Result<serde_json::Value, ServiceError> {
    if !valid_bounded_id(&args.plan_id)
        || !valid_slug(&args.slug)
        || !valid_bounded_id(&args.plan_revision_id)
    {
        return Err(invalid_request());
    }
    let root = authorized_root(services, args.worktree_path, user_id)?;
    let digest = digest_hex(args.body.as_bytes());
    let document = PreparedDoc {
        logical_path: "plan.md".to_string(),
        kind: "plan".to_string(),
        exec_task_id: None,
        body: args.body.clone(),
        digest: digest.clone(),
    };
    write_revision(
        &root,
        &args.slug,
        &args.plan_id,
        &args.plan_revision_id,
        &[document],
        &[],
        &digest,
        &digest,
    )
    .map_err(|_| disk_error())?;
    exec_domain::exec::materialize_implementation_snapshot(
        &root,
        &args.slug,
        &args.plan_revision_id,
        &args.body,
    )?;
    to_json(&())
}

#[derive(Deserialize)]
pub(super) struct PlanArgs {
    pub(super) plan_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub(super) struct WritePlanArgs {
    pub(super) plan_id: String,
    pub(super) body: String,
    pub(super) expected_digest: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub(super) struct WorktreeTextArgs {
    pub(super) slug: String,
    pub(super) worktree_path: String,
    pub(super) body: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub(super) struct MaterializeSnapshotArgs {
    pub(super) plan_id: String,
    pub(super) slug: String,
    pub(super) plan_revision_id: String,
    pub(super) worktree_path: String,
    pub(super) body: String,
}
