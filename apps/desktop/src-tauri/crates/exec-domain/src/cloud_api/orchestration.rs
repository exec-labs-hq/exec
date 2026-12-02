//! Typed orchestration-configuration calls against the signed-in user's
//! authoritative record in Postgres.
//!
//! Delegation settings, roles, and skills belong to the account, not to a
//! laptop, so they are not projections of a device decision: they are read and
//! written here directly. The cloud scopes every call to the session's user.

use super::{send, CloudGateway, Request};

use crate::reliability::ServiceError;

#[path = "orchestration/skills.rs"]
mod skills;
#[path = "orchestration/types.rs"]
mod types;
pub use skills::{
    get_skill, list_skill_summaries, preview_of, skill_bodies, SkillReads, SkillSummary,
};

#[allow(unused_imports)]
pub use types::{
    BuiltinRoleRoute, BuiltinRoleRouteInput, OrchestrationSettings, Role, RoleCandidate,
    RoleCandidateInput, RoleInput, Skill, SkillInput,
};
use types::{BuiltinRoleRoutesEnvelope, RolesEnvelope, SkillsEnvelope};

const MAX_IDENTIFIER_BYTES: usize = 128;

fn invalid_request() -> ServiceError {
    ServiceError::new(
        "invalid_request",
        "That orchestration action could not be completed.",
        false,
    )
}

/// Validate an id before it becomes a path segment, so a malformed one never
/// costs a round trip and can never escape the host.
fn identifier(value: &str) -> Result<&str, ServiceError> {
    let valid = !value.is_empty()
        && value.len() <= MAX_IDENTIFIER_BYTES
        && value
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-');
    valid.then_some(value).ok_or_else(invalid_request)
}

// -- settings -----------------------------------------------------------------

pub async fn get_settings(
    gateway: &dyn CloudGateway,
) -> Result<OrchestrationSettings, ServiceError> {
    send(gateway, Request::get(&["v1", "orchestration", "settings"])).await
}

pub async fn update_settings(
    gateway: &dyn CloudGateway,
    settings: OrchestrationSettings,
) -> Result<OrchestrationSettings, ServiceError> {
    send(
        gateway,
        Request::put(&["v1", "orchestration", "settings"], settings)?,
    )
    .await
}

// -- roles --------------------------------------------------------------------

pub async fn list_roles(gateway: &dyn CloudGateway) -> Result<Vec<Role>, ServiceError> {
    let envelope: RolesEnvelope =
        send(gateway, Request::get(&["v1", "orchestration", "roles"])).await?;
    Ok(envelope.roles)
}

pub async fn save_role(gateway: &dyn CloudGateway, input: RoleInput) -> Result<Role, ServiceError> {
    send(
        gateway,
        Request::post(&["v1", "orchestration", "roles"], input)?,
    )
    .await
}

pub async fn delete_role(gateway: &dyn CloudGateway, role_id: &str) -> Result<(), ServiceError> {
    let id = identifier(role_id)?;
    let _: serde_json::Value = send(
        gateway,
        Request::delete(&["v1", "orchestration", "roles", id]),
    )
    .await?;
    Ok(())
}

/// Read one role by id, resolved from the user's list. Admission needs
/// exactly one role's route and snapshot, and the list is small and already
/// cache-friendly, so this avoids a second endpoint.
pub async fn get_role(
    gateway: &dyn CloudGateway,
    role_id: &str,
) -> Result<Option<Role>, ServiceError> {
    let roles = list_roles(gateway).await?;
    Ok(roles
        .into_iter()
        .find(|role| role.id == role_id || role.slug == role_id))
}

/// Lists the user's routes that override only the candidates of a built-in role.
pub async fn list_builtin_role_routes(
    gateway: &dyn CloudGateway,
) -> Result<Vec<BuiltinRoleRoute>, ServiceError> {
    let envelope: BuiltinRoleRoutesEnvelope = send(
        gateway,
        Request::get(&["v1", "orchestration", "builtin-role-routes"]),
    )
    .await?;
    Ok(envelope.routes)
}

/// Persists a replacement candidate route without allowing edits to the built-in job definition.
pub async fn save_builtin_role_route(
    gateway: &dyn CloudGateway,
    role_id: &str,
    input: BuiltinRoleRouteInput,
) -> Result<BuiltinRoleRoute, ServiceError> {
    let id = identifier(role_id)?;
    send(
        gateway,
        Request::put(&["v1", "orchestration", "builtin-role-routes", id], input)?,
    )
    .await
}

/// Removes the user's saved route override for a built-in role, resetting to automatic routing.
pub async fn delete_builtin_role_route(
    gateway: &dyn CloudGateway,
    role_id: &str,
) -> Result<(), ServiceError> {
    let id = identifier(role_id)?;
    let _: serde_json::Value = send(
        gateway,
        Request::delete(&["v1", "orchestration", "builtin-role-routes", id]),
    )
    .await?;
    Ok(())
}

// -- skills -------------------------------------------------------------------

pub async fn list_skills(gateway: &dyn CloudGateway) -> Result<Vec<Skill>, ServiceError> {
    let envelope: SkillsEnvelope =
        send(gateway, Request::get(&["v1", "orchestration", "skills"])).await?;
    Ok(envelope.skills)
}

pub async fn save_skill(
    gateway: &dyn CloudGateway,
    input: SkillInput,
) -> Result<Skill, ServiceError> {
    send(
        gateway,
        Request::post(&["v1", "orchestration", "skills"], input)?,
    )
    .await
}

pub async fn delete_skill(gateway: &dyn CloudGateway, skill_id: &str) -> Result<(), ServiceError> {
    let id = identifier(skill_id)?;
    let _: serde_json::Value = send(
        gateway,
        Request::delete(&["v1", "orchestration", "skills", id]),
    )
    .await?;
    Ok(())
}
