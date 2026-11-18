//! Typed orchestration-configuration calls against the organization's
//! authoritative record in Postgres.
//!
//! Delegation settings, roles, and skills belong to a team, not to a laptop, so
//! unlike Loops these are not projections of a device decision: they are read
//! and written here directly, exactly as organization membership is. The desktop
//! resolves the active organization from the signed-in session and never lets
//! the renderer choose it.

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

fn organization_id(value: &str) -> Result<&str, ServiceError> {
    let valid = value.len() <= MAX_IDENTIFIER_BYTES
        && value.starts_with("org_")
        && value.len() > 4
        && value[4..].chars().all(|c| c.is_ascii_alphanumeric());
    valid.then_some(value).ok_or_else(invalid_request)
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
    organization_id_value: &str,
) -> Result<OrchestrationSettings, ServiceError> {
    let org = organization_id(organization_id_value)?;
    send(
        gateway,
        Request::get(&["v1", "organizations", org, "orchestration", "settings"]),
    )
    .await
}

pub async fn update_settings(
    gateway: &dyn CloudGateway,
    organization_id_value: &str,
    settings: OrchestrationSettings,
) -> Result<OrchestrationSettings, ServiceError> {
    let org = organization_id(organization_id_value)?;
    send(
        gateway,
        Request::put(
            &["v1", "organizations", org, "orchestration", "settings"],
            settings,
        )?,
    )
    .await
}

// -- roles --------------------------------------------------------------------

pub async fn list_roles(
    gateway: &dyn CloudGateway,
    organization_id_value: &str,
) -> Result<Vec<Role>, ServiceError> {
    let org = organization_id(organization_id_value)?;
    let envelope: RolesEnvelope = send(
        gateway,
        Request::get(&["v1", "organizations", org, "orchestration", "roles"]),
    )
    .await?;
    Ok(envelope.roles)
}

pub async fn save_role(
    gateway: &dyn CloudGateway,
    organization_id_value: &str,
    input: RoleInput,
) -> Result<Role, ServiceError> {
    let org = organization_id(organization_id_value)?;
    send(
        gateway,
        Request::post(
            &["v1", "organizations", org, "orchestration", "roles"],
            input,
        )?,
    )
    .await
}

pub async fn delete_role(
    gateway: &dyn CloudGateway,
    organization_id_value: &str,
    role_id: &str,
) -> Result<(), ServiceError> {
    let org = organization_id(organization_id_value)?;
    let id = identifier(role_id)?;
    let _: serde_json::Value = send(
        gateway,
        Request::delete(&["v1", "organizations", org, "orchestration", "roles", id]),
    )
    .await?;
    Ok(())
}

/// Read one role by id, resolved from the organization's list. Admission needs
/// exactly one role's route and snapshot, and the list is small and already
/// cache-friendly, so this avoids a second endpoint.
pub async fn get_role(
    gateway: &dyn CloudGateway,
    organization_id_value: &str,
    role_id: &str,
) -> Result<Option<Role>, ServiceError> {
    let roles = list_roles(gateway, organization_id_value).await?;
    Ok(roles
        .into_iter()
        .find(|role| role.id == role_id || role.slug == role_id))
}

/// Lists organization-owned routes that override only the candidates of a built-in role.
pub async fn list_builtin_role_routes(
    gateway: &dyn CloudGateway,
    organization_id_value: &str,
) -> Result<Vec<BuiltinRoleRoute>, ServiceError> {
    let org = organization_id(organization_id_value)?;
    let envelope: BuiltinRoleRoutesEnvelope = send(
        gateway,
        Request::get(&[
            "v1",
            "organizations",
            org,
            "orchestration",
            "builtin-role-routes",
        ]),
    )
    .await?;
    Ok(envelope.routes)
}

/// Persists a replacement candidate route without allowing edits to the built-in job definition.
pub async fn save_builtin_role_route(
    gateway: &dyn CloudGateway,
    organization_id_value: &str,
    role_id: &str,
    input: BuiltinRoleRouteInput,
) -> Result<BuiltinRoleRoute, ServiceError> {
    let org = organization_id(organization_id_value)?;
    let id = identifier(role_id)?;
    send(
        gateway,
        Request::put(
            &[
                "v1",
                "organizations",
                org,
                "orchestration",
                "builtin-role-routes",
                id,
            ],
            input,
        )?,
    )
    .await
}

// -- skills -------------------------------------------------------------------

pub async fn list_skills(
    gateway: &dyn CloudGateway,
    organization_id_value: &str,
) -> Result<Vec<Skill>, ServiceError> {
    let org = organization_id(organization_id_value)?;
    let envelope: SkillsEnvelope = send(
        gateway,
        Request::get(&["v1", "organizations", org, "orchestration", "skills"]),
    )
    .await?;
    Ok(envelope.skills)
}

pub async fn save_skill(
    gateway: &dyn CloudGateway,
    organization_id_value: &str,
    input: SkillInput,
) -> Result<Skill, ServiceError> {
    let org = organization_id(organization_id_value)?;
    send(
        gateway,
        Request::post(
            &["v1", "organizations", org, "orchestration", "skills"],
            input,
        )?,
    )
    .await
}

pub async fn delete_skill(
    gateway: &dyn CloudGateway,
    organization_id_value: &str,
    skill_id: &str,
) -> Result<(), ServiceError> {
    let org = organization_id(organization_id_value)?;
    let id = identifier(skill_id)?;
    let _: serde_json::Value = send(
        gateway,
        Request::delete(&["v1", "organizations", org, "orchestration", "skills", id]),
    )
    .await?;
    Ok(())
}
