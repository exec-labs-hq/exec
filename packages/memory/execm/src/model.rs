//! Unified memory data model — mirrors `packages/core/src/memory/types.ts`.
//! Any change here must be mirrored there (and vice versa); there is no code
//! generation between the two today, so keep field names/shapes identical.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MemoryKind {
    Trace,
    Fact,
    Episode,
    StandingContext,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MemorySourceKind {
    Agent,
    Screen,
    Meeting,
    Tool,
    User,
    Code,
    Document,
    Import,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MemoryScopeKind {
    User,
    Workspace,
    Session,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MemorySource {
    pub kind: MemorySourceKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MemoryScope {
    pub kind: MemoryScopeKind,
    #[serde(rename = "userId")]
    pub user_id: String,
    #[serde(
        rename = "workspaceId",
        default,
        skip_serializing_if = "Option::is_none"
    )]
    pub workspace_id: Option<String>,
    #[serde(rename = "sessionId", default, skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MemoryNode {
    pub id: String,
    pub kind: MemoryKind,
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub summary: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub embedding: Option<Vec<f32>>,
    #[serde(rename = "createdAt")]
    pub created_at: i64,
    #[serde(rename = "updatedAt")]
    pub updated_at: i64,
    pub source: MemorySource,
    pub scope: MemoryScope,
    #[serde(default)]
    pub entities: Vec<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub importance: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ttl: Option<i64>,
    #[serde(default)]
    pub refs: Vec<String>,
    #[serde(default)]
    pub provenance: HashMap<String, String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MemoryEdge {
    pub from: String,
    pub to: String,
    pub relation: String,
    pub weight: f64,
    #[serde(rename = "createdAt")]
    pub created_at: i64,
}

/// New-node payload as received over the wire (no id/timestamps yet — the
/// store assigns those).
#[derive(Debug, Clone, Deserialize)]
pub struct NewMemoryNode {
    pub kind: MemoryKind,
    pub text: String,
    #[serde(default)]
    pub summary: Option<String>,
    #[serde(default)]
    pub embedding: Option<Vec<f32>>,
    pub source: MemorySource,
    pub scope: MemoryScope,
    #[serde(default)]
    pub entities: Vec<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub importance: f64,
    #[serde(default)]
    pub ttl: Option<i64>,
    #[serde(default)]
    pub refs: Vec<String>,
    #[serde(default)]
    pub provenance: HashMap<String, String>,
}

/// New-edge payload as received over the wire (`from` is implied by the
/// enclosing write job's node id once assigned, so it's optional here).
#[derive(Debug, Clone, Deserialize)]
pub struct NewMemoryEdge {
    #[serde(default)]
    pub from: Option<String>,
    pub to: String,
    pub relation: String,
    #[serde(default)]
    pub weight: f64,
}

pub const MEMORY_OPEN_DEFAULT_MAX_BYTES: u32 = 4096;
pub const MEMORY_OPEN_HARD_MAX_BYTES: u32 = 65536;

pub fn now_ms() -> i64 {
    use std::time::{SystemTime, UNIX_EPOCH};
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}
