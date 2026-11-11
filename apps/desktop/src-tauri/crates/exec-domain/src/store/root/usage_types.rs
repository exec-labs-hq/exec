use serde::{Deserialize, Serialize};

/// One data-driven model selection (feature 2026-07-27, T6.D).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ModelProfile {
    pub id: String,
    pub purpose: String,
    pub tier: String,
    pub provider: String,
    pub model_id: String,
    pub params_json: String,
    pub is_default: bool,
}

/// One usage record in the local outbox (feature 2026-07-27, T5.E).
///
/// The local row is written first so usage survives an offline session.
/// `synced_at` is null until the reconciler drains it to Postgres with
/// `ON CONFLICT (request_id) DO NOTHING` so a retry never double-bills.
#[allow(dead_code)]
#[derive(Debug, Clone)]
pub struct NewUsageEvent<'a> {
    pub id: &'a str,
    pub request_id: &'a str,
    pub user_id: &'a str,
    /// The organization active when this usage occurred. Recorded at creation
    /// and never rewritten, so switching Workspaces cannot re-attribute history.
    pub organization_id: Option<&'a str>,
    pub thread_id: Option<&'a str>,
    pub realtime_session_id: Option<&'a str>,
    pub capability: &'a str,
    pub path: &'a str,
    pub provider: &'a str,
    pub model_requested: &'a str,
    pub model_resolved: &'a str,
    pub status: &'a str,
    pub cost_source: &'a str,
    pub cost_accuracy: &'a str,
    pub cost_status: &'a str,
    pub input_tokens: i64,
    pub output_tokens: i64,
    pub cached_read_tokens: i64,
    pub audio_input_tokens: i64,
    pub audio_output_tokens: i64,
    pub total_tokens: i64,
    pub audio_input_ms: i64,
    pub audio_output_ms: i64,
    pub total_cost_usd: &'a str,
    pub now: i64,
    pub synced_at: Option<i64>,
}

/// A realtime session to open, with optional lineage to its predecessor
/// (feature 2026-07-27, T11). Wired to the rollover manager during the T8
/// voxSession cutover; the durable writer lands here first, under test.
#[allow(dead_code)]
#[derive(Debug, Clone)]
pub struct NewRealtimeSession<'a> {
    pub id: &'a str,
    /// `None` for a call that began before any conversation existed.
    pub conversation_id: Option<&'a str>,
    pub user_id: &'a str,
    pub provider: &'a str,
    pub model: &'a str,
    pub voice: &'a str,
    pub predecessor_id: Option<&'a str>,
    pub surface: &'a str,
    pub started_at: i64,
}

/// One drain batch: the organization that owned the usage when it happened,
/// and the events belonging to that owner. `None` is pre-organization history.
pub type UsageBatch = (Option<String>, Vec<PendingUsageEvent>);

/// An unsynced usage row awaiting reconciliation to the server.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PendingUsageEvent {
    pub request_id: String,
    pub provider: String,
    pub model_requested: String,
    pub model_resolved: String,
    pub input_tokens: i64,
    pub output_tokens: i64,
    pub cached_read_tokens: i64,
    pub audio_input_tokens: i64,
    pub audio_output_tokens: i64,
    pub total_tokens: i64,
    pub audio_input_ms: i64,
    pub audio_output_ms: i64,
    pub total_cost_usd: String,
    pub created_at: i64,
}
