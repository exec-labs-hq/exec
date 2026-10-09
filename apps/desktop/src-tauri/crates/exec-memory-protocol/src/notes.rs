//! Checked file references and note-tool contracts. Roots come from the host.

use crate::types::MemoryStatus;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CheckoutContext {
    pub project_id: String,
    pub root_path: String,
    pub session_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NoteReadRef {
    pub read_token: String,
    pub revision: u32,
    pub content_hash: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CheckedWrite {
    pub checkout: Option<CheckoutContext>,
    pub read_ref: Option<NoteReadRef>,
    pub operation_id: String,
    #[serde(default)]
    pub dry_run: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RetrievalScope {
    Personal,
    Project,
    #[default]
    All,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RetrievalStatus {
    #[default]
    Active,
    Archived,
    Superseded,
    All,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RetrievalSort {
    #[default]
    Relevance,
    Recent,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RetrievalDetail {
    #[default]
    Snippet,
    Full,
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct RetrieveRequest {
    pub query: Option<String>,
    pub task: Option<String>,
    pub project_id: Option<String>,
    pub labels: Vec<String>,
    pub id: Option<String>,
    pub path: Option<String>,
    pub scope: RetrievalScope,
    pub status: RetrievalStatus,
    pub updated_since: Option<String>,
    pub sort: RetrievalSort,
    pub limit: Option<usize>,
    pub cursor: Option<String>,
    pub detail: RetrievalDetail,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RetrievedNote {
    pub id: String,
    pub scope: RetrievalScope,
    pub path: String,
    pub read_token: String,
    pub content_hash: String,
    pub title: String,
    pub labels: Vec<String>,
    pub applies_when: Option<String>,
    pub revision: u32,
    pub created: String,
    pub updated: String,
    pub status: MemoryStatus,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub snippet: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lines: Option<Vec<String>>,
    pub score: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RetrievePage {
    pub items: Vec<RetrievedNote>,
    pub total: usize,
    pub truncated: bool,
    pub next_cursor: Option<String>,
    pub mode: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NoteIndex {
    pub path: String,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct LaneCounts {
    pub active: usize,
    pub archived: usize,
    pub superseded: usize,
    pub overflow: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct UnreadableNote {
    pub path: String,
    pub reason: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NotesOverview {
    pub personal_index: Option<NoteIndex>,
    pub project_index: Option<NoteIndex>,
    pub personal_counts: LaneCounts,
    pub project_counts: LaneCounts,
    pub unreadable: Vec<UnreadableNote>,
    pub project_id: Option<String>,
    pub project_root: Option<String>,
    pub incomplete: bool,
}
