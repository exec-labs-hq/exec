//! The role a worker was delegated with, frozen at delegate time.
//!
//! Queue drain, retry, restart recovery, and fallback read this snapshot and
//! never fetch the role again, so a queued worker keeps the role it was given
//! even if the role is edited or the network is gone. The canonical text is JSON
//! with sorted keys, so equal snapshots hash equal and a replay is detected.

use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use super::types::SwarmIsolation;
use crate::store::orchestration::MutationCapability;

/// The snapshot format version.
pub const SNAPSHOT_VERSION: u8 = 1;
/// The most bytes of canonical snapshot text, so a role that could never launch is refused at delegate time.
pub const SNAPSHOT_MAX_BYTES: usize = 49_152;

super::wire_enum::wire_enum! {
    /// Where the role came from.
    pub enum RoleSource {
        Builtin = "builtin",
        Settings = "settings",
        Adhoc = "adhoc",
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SnapshotCandidate {
    pub position: i64,
    /// `managed` or `terminal`.
    pub mode: String,
    pub agent: String,
    pub model: Option<String>,
    pub effort: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RoleSnapshot {
    pub source: RoleSource,
    pub role_id: String,
    pub slug: String,
    pub name: String,
    pub summary: String,
    pub instructions: String,
    pub mutation: MutationCapability,
    pub isolation: SwarmIsolation,
    pub base_commit_sha: Option<String>,
    pub planner: bool,
    pub can_delegate: bool,
    pub skill_body: Option<String>,
    pub candidates: Vec<SnapshotCandidate>,
}

impl RoleSnapshot {
    fn to_value(&self) -> Value {
        json!({
            "v": SNAPSHOT_VERSION,
            "source": self.source.as_str(),
            "roleId": self.role_id,
            "slug": self.slug,
            "name": self.name,
            "summary": self.summary,
            "instructions": self.instructions,
            "mutation": self.mutation.as_str(),
            "isolation": self.isolation.as_str(),
            "baseCommitSha": self.base_commit_sha,
            "planner": self.planner,
            "canDelegate": self.can_delegate,
            "skillBody": self.skill_body,
            "candidates": self.candidates.iter().map(|c| json!({
                "position": c.position,
                "mode": c.mode,
                "agent": c.agent,
                "model": c.model,
                "effort": c.effort,
            })).collect::<Vec<_>>(),
        })
    }

    /// A snapshot from its canonical text, as stored. The text is written only by
    /// [`Self::canonical_json`], so anything else is a corrupt row.
    pub fn from_json(text: &str) -> Result<Self, String> {
        let corrupt = || "A stored role snapshot is unreadable.".to_string();
        let value: Value = serde_json::from_str(text).map_err(|_| corrupt())?;
        let string = |key: &str| value[key].as_str().map(str::to_string).ok_or_else(corrupt);
        let optional = |key: &str| value[key].as_str().map(str::to_string);
        let candidates = value["candidates"]
            .as_array()
            .ok_or_else(corrupt)?
            .iter()
            .map(|c| {
                Ok(SnapshotCandidate {
                    position: c["position"].as_i64().ok_or_else(corrupt)?,
                    mode: c["mode"].as_str().ok_or_else(corrupt)?.to_string(),
                    agent: c["agent"].as_str().ok_or_else(corrupt)?.to_string(),
                    model: c["model"].as_str().map(str::to_string),
                    effort: c["effort"].as_str().map(str::to_string),
                })
            })
            .collect::<Result<Vec<_>, String>>()?;
        Ok(Self {
            source: RoleSource::parse(&string("source")?).ok_or_else(corrupt)?,
            role_id: string("roleId")?,
            slug: string("slug")?,
            name: string("name")?,
            summary: string("summary")?,
            instructions: string("instructions")?,
            mutation: MutationCapability::parse(&string("mutation")?),
            isolation: SwarmIsolation::parse(&string("isolation")?).ok_or_else(corrupt)?,
            base_commit_sha: optional("baseCommitSha"),
            planner: value["planner"].as_bool().ok_or_else(corrupt)?,
            can_delegate: value["canDelegate"].as_bool().ok_or_else(corrupt)?,
            skill_body: optional("skillBody"),
            candidates,
        })
    }

    /// The canonical text. `Value` keeps keys sorted, so this is stable.
    pub fn canonical_json(&self) -> String {
        self.to_value().to_string()
    }

    /// The lowercase hex SHA-256 of the canonical text.
    pub fn sha256(&self) -> String {
        sha256_hex(&self.canonical_json())
    }
}

pub fn sha256_hex(text: &str) -> String {
    format!("{:x}", Sha256::digest(text.as_bytes()))
}
