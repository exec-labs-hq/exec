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

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoleCandidate {
    pub position: i64,
    pub interface_mode: String,
    pub harness_id: String,
    pub model_id: Option<String>,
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
    pub candidates: Vec<RoleCandidateInput>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoleCandidateInput {
    pub interface_mode: String,
    pub harness_id: String,
    pub model_id: Option<String>,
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
    pub(super) roles: Vec<Role>,
}

#[derive(Debug, Deserialize)]
pub(super) struct SkillsEnvelope {
    pub(super) skills: Vec<Skill>,
}
