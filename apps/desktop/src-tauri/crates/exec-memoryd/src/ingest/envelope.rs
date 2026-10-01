//! Trajectory event envelope representation for ingestion.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IngestEventEnvelope {
    pub harness_id: String,
    pub native_session_id: String,
    pub logical_key: String,
    pub event_kind: String,
    pub sequence: i64,
    pub occurred_at: i64,
    pub role: Option<String>,
    pub tool_name: Option<String>,
    pub content: Option<String>,
    #[serde(default)]
    pub result_summary: Option<String>,
    pub metadata: Option<serde_json::Value>,
    pub workspace_root: Option<String>,
    pub project_id: Option<String>,
    pub outcome: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IngestBatch {
    pub events: Vec<IngestEventEnvelope>,
}
