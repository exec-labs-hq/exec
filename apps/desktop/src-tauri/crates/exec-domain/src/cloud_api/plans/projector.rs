use super::super::{send, CloudGateway, Request};

use super::validation::{organization_id as validate_organization_id, plan_id as validate_plan_id};
use crate::reliability::ServiceError;

/// Index a snapshot the projector already published to disk. Idempotent by
/// `plan_revision_id`, so a retry after a failed index never duplicates rows.
pub async fn confirm_plan(
    gateway: &dyn CloudGateway,
    organization_id: &str,
    plan_id: &str,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    let org = validate_organization_id(organization_id)?;
    let id = validate_plan_id(plan_id)?;
    send(
        gateway,
        Request::post(
            &["v1", "organizations", org, "plans", id, "confirm"],
            payload,
        )?,
    )
    .await
}

/// Ingest one id-keyed task transition read from the mutable progress area.
pub async fn observe_task(
    gateway: &dyn CloudGateway,
    organization_id: &str,
    plan_id: &str,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    let org = validate_organization_id(organization_id)?;
    let id = validate_plan_id(plan_id)?;
    send(
        gateway,
        Request::post(
            &["v1", "organizations", org, "plans", id, "observe"],
            payload,
        )?,
    )
    .await
}
