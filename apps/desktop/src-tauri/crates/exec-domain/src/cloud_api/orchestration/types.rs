//! Wire types for the per-user orchestration API.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OrchestrationSettings {
    pub open_tabs_in_background: bool,
    pub delegation_enabled: bool,
    #[serde(default)]
    pub rsi_swarm_enabled: bool,
}

impl Default for OrchestrationSettings {
    fn default() -> Self {
        Self {
            open_tabs_in_background: true,
            delegation_enabled: true,
            rsi_swarm_enabled: false,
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
    #[serde(default)]
    pub can_delegate: bool,
    pub skill_id: Option<String>,
    #[serde(default, deserialize_with = "deserialize_null_default")]
    pub candidates: Vec<RoleCandidate>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub route_customized: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub route_degraded: bool,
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
    #[serde(default)]
    pub can_delegate: bool,
    pub skill_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub client_request_id: Option<String>,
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

/// A user-owned route override for one product-default worker role.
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

    #[test]
    fn settings_and_role_input_roundtrip_rsi_swarm_can_delegate_and_client_request_id() {
        let settings = OrchestrationSettings::default();
        assert!(!settings.rsi_swarm_enabled);
        let legacy: OrchestrationSettings =
            serde_json::from_str(r#"{"openTabsInBackground":true,"delegationEnabled":true}"#)
                .unwrap();
        assert!(!legacy.rsi_swarm_enabled);

        let input = RoleInput {
            id: None,
            name: "Ad-hoc Reviewer".into(),
            summary: "Reviews migrations".into(),
            instructions: "Check every migration".into(),
            mutation_capability: "read_only".into(),
            planner_capability: false,
            can_delegate: true,
            skill_id: None,
            client_request_id: Some("save-req-12345678".into()),
            candidates: Vec::new(),
        };
        let value = serde_json::to_value(&input).unwrap();
        assert_eq!(value["canDelegate"], true);
        assert_eq!(value["clientRequestId"], "save-req-12345678");
    }
}
