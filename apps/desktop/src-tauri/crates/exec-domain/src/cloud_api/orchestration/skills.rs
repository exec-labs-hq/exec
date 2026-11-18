//! Skill reads that avoid shipping every instruction body (REV-030).
//!
//! A skill body is a few kilobytes of markdown that only matters once a skill is opened, published
//! or handed to a worker. Lists use the gateway's summary view, and one body is fetched on demand.
//! A gateway that predates the summary view ignores the request and answers with bodies, and one
//! that predates the detail route refuses it, so both cases fall back to the full list.

use serde::{Deserialize, Serialize};

use super::{organization_id, send, CloudGateway, Request, Skill, SkillsEnvelope};
use crate::reliability::ServiceError;

/// Longest preview kept, matching the gateway's bound.
const PREVIEW_CHARS: usize = 512;

/// How skills are read. `Full` is the previous behavior: every body on every list.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SkillReads {
    Summary,
    Full,
}

impl SkillReads {
    pub fn from_switch() -> Self {
        if crate::lifecycle_switch::enabled(crate::lifecycle_switch::SKILLS_SUMMARY) {
            Self::Summary
        } else {
            Self::Full
        }
    }
}

/// A skill without its body. `preview` starts the body after leading blank space.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SkillSummary {
    pub id: String,
    pub name: String,
    pub slug: String,
    pub preview: String,
    pub created_at: String,
    pub updated_at: String,
}

/// Either list shape: a summary row has `preview`, a full row has `body`.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SkillRow {
    id: String,
    name: String,
    slug: String,
    #[serde(default)]
    body: Option<String>,
    #[serde(default)]
    preview: Option<String>,
    created_at: String,
    updated_at: String,
}

#[derive(Debug, Deserialize)]
struct RowsEnvelope {
    #[serde(default)]
    skills: Option<Vec<SkillRow>>,
}

pub fn preview_of(body: &str) -> String {
    body.trim_start_matches([' ', '\t', '\r', '\n'])
        .chars()
        .take(PREVIEW_CHARS)
        .collect()
}

impl From<SkillRow> for SkillSummary {
    fn from(row: SkillRow) -> Self {
        let preview = row
            .preview
            .unwrap_or_else(|| preview_of(row.body.as_deref().unwrap_or_default()));
        Self {
            id: row.id,
            name: row.name,
            slug: row.slug,
            preview,
            created_at: row.created_at,
            updated_at: row.updated_at,
        }
    }
}

pub async fn list_skill_summaries(
    gateway: &dyn CloudGateway,
    organization_id_value: &str,
    reads: SkillReads,
) -> Result<Vec<SkillSummary>, ServiceError> {
    let org = organization_id(organization_id_value)?;
    let segments = ["v1", "organizations", org, "orchestration", "skills"];
    let query = [("projection", "summary".to_string())];
    let request = match reads {
        SkillReads::Summary => Request::get(&segments).with_query(&query),
        SkillReads::Full => Request::get(&segments),
    };
    let envelope: RowsEnvelope = send(gateway, request).await?;
    Ok(envelope
        .skills
        .unwrap_or_default()
        .into_iter()
        .map(SkillSummary::from)
        .collect())
}

fn unavailable() -> ServiceError {
    ServiceError::new("skill_unavailable", "That skill is unavailable.", false)
}

/// One skill with its body. A skill that is gone, or belongs to another organization, is
/// `skill_unavailable`.
pub async fn get_skill(
    gateway: &dyn CloudGateway,
    organization_id_value: &str,
    skill_id: &str,
    reads: SkillReads,
) -> Result<Skill, ServiceError> {
    let org = organization_id(organization_id_value)?;
    let id = super::identifier(skill_id)?;
    if reads == SkillReads::Summary {
        let segments = ["v1", "organizations", org, "orchestration", "skills", id];
        match send::<Skill>(gateway, Request::get(&segments)).await {
            Ok(skill) => return Ok(skill),
            Err(error) if error.code == "not_found" => return Err(unavailable()),
            // An older gateway has no detail route and answers without a reviewed error code.
            Err(error) if error.code == "cloud_request_failed" => {}
            Err(error) => return Err(error),
        }
    }
    let envelope: SkillsEnvelope = send(
        gateway,
        Request::get(&["v1", "organizations", org, "orchestration", "skills"]),
    )
    .await?;
    envelope
        .skills
        .into_iter()
        .find(|skill| skill.id == id)
        .ok_or_else(unavailable)
}

/// Bodies of exactly the named skills, for roles that reference them. A skill that is gone is
/// left out, so its role simply has no body. `Full` keeps the single list the earlier build made.
pub async fn skill_bodies(
    gateway: &dyn CloudGateway,
    organization_id_value: &str,
    skill_ids: &std::collections::BTreeSet<&str>,
    reads: SkillReads,
) -> Result<std::collections::BTreeMap<String, String>, ServiceError> {
    let mut bodies = std::collections::BTreeMap::new();
    if skill_ids.is_empty() {
        return Ok(bodies);
    }
    if reads == SkillReads::Full {
        let org = organization_id(organization_id_value)?;
        let envelope: SkillsEnvelope = send(
            gateway,
            Request::get(&["v1", "organizations", org, "orchestration", "skills"]),
        )
        .await?;
        bodies.extend(
            envelope
                .skills
                .into_iter()
                .map(|skill| (skill.id, skill.body)),
        );
        return Ok(bodies);
    }
    for id in skill_ids {
        match get_skill(gateway, organization_id_value, id, reads).await {
            Ok(skill) => {
                bodies.insert(skill.id, skill.body);
            }
            Err(error) if error.code == "skill_unavailable" => {}
            Err(error) => return Err(error),
        }
    }
    Ok(bodies)
}

#[cfg(test)]
#[path = "skills_tests.rs"]
mod tests;
