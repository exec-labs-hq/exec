//! Wire types for the organization-scoped orchestration API.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OrchestrationSettings {
    pub max_active_workers: i64,
    pub max_active_mutation_workers: i64,
    pub open_tabs_in_background: bool,
    pub delegation_enabled: bool,
}

impl Default for OrchestrationSettings {
    fn default() -> Self {
        Self {
            max_active_workers: 4,
            max_active_mutation_workers: 1,
            open_tabs_in_background: true,
            delegation_enabled: true,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoleCandidate {
    pub position: i64,
    pub interface_mode: String,
    pub harness_id: String,
    pub model_id: Option<String>,
    pub model_effort: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Role {
    pub id: String,
    pub built_in: bool,
    pub slug: String,
    pub name: String,
    pub summary: String,
    pub instructions: String,
    pub mutation_capability: String,
    pub planner_capability: bool,
    pub skill_id: Option<String>,
    #[serde(default, deserialize_with = "deserialize_null_default")]
    pub candidates: Vec<RoleCandidate>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoleInput {
    pub id: Option<String>,
    pub name: String,
    pub summary: String,
    pub instructions: String,
    pub mutation_capability: String,
    pub planner_capability: bool,
    pub skill_id: Option<String>,
    #[serde(default, deserialize_with = "deserialize_null_default")]
    pub candidates: Vec<RoleCandidateInput>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoleCandidateInput {
    pub interface_mode: String,
    pub harness_id: String,
    pub model_id: Option<String>,
    pub model_effort: Option<String>,
}

/// An organization-owned route override for one product-default worker role.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BuiltinRoleRoute {
    pub role_id: String,
    #[serde(default, deserialize_with = "deserialize_null_default")]
    pub candidates: Vec<RoleCandidate>,
}

/// The only mutable portion of a product-default worker role.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BuiltinRoleRouteInput {
    #[serde(default, deserialize_with = "deserialize_null_default")]
    pub candidates: Vec<RoleCandidateInput>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Skill {
    pub id: String,
    pub name: String,
    pub slug: String,
    pub body: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillInput {
    pub id: Option<String>,
    pub name: String,
    pub body: String,
}

#[derive(Debug, Deserialize)]
pub(super) struct RolesEnvelope {
    #[serde(default, deserialize_with = "deserialize_null_default")]
    pub(super) roles: Vec<Role>,
}

#[derive(Debug, Deserialize)]
pub(super) struct SkillsEnvelope {
    #[serde(default, deserialize_with = "deserialize_null_default")]
    pub(super) skills: Vec<Skill>,
}

#[derive(Debug, Deserialize)]
pub(super) struct BuiltinRoleRoutesEnvelope {
    #[serde(default, deserialize_with = "deserialize_null_default")]
    pub(super) routes: Vec<BuiltinRoleRoute>,
}

fn deserialize_null_default<'de, D, T>(deserializer: D) -> Result<T, D::Error>
where
    D: serde::Deserializer<'de>,
    T: Default + Deserialize<'de>,
{
    let opt = Option::deserialize(deserializer)?;
    Ok(opt.unwrap_or_default())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roles_envelope_deserializes_null_and_empty_cleanly() {
        let from_null: RolesEnvelope = serde_json::from_str(r#"{"roles": null}"#).unwrap();
        assert!(from_null.roles.is_empty());

        let from_empty: RolesEnvelope = serde_json::from_str(r#"{"roles": []}"#).unwrap();
        assert!(from_empty.roles.is_empty());

        let from_missing: RolesEnvelope = serde_json::from_str(r#"{}"#).unwrap();
        assert!(from_missing.roles.is_empty());
    }

    #[test]
    fn skills_envelope_deserializes_null_and_empty_cleanly() {
        let from_null: SkillsEnvelope = serde_json::from_str(r#"{"skills": null}"#).unwrap();
        assert!(from_null.skills.is_empty());

        let from_empty: SkillsEnvelope = serde_json::from_str(r#"{"skills": []}"#).unwrap();
        assert!(from_empty.skills.is_empty());

        let from_missing: SkillsEnvelope = serde_json::from_str(r#"{}"#).unwrap();
        assert!(from_missing.skills.is_empty());
    }
}
