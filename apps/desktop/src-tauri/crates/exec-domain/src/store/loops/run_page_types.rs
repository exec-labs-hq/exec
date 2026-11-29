use serde::Serialize;

use crate::loops::settings::IsolationMode;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunPage {
    #[serde(rename = "loop")]
    pub loop_info: PageLoop,
    pub run: PageRun,
    pub pause: Option<PagePause>,
    pub events: Vec<PageEvent>,
    pub workspace: Option<PageWorkspace>,
    pub resume: PageResume,
    /// The agent's recap, continuation handoff, or blocked question.
    pub summary: Option<String>,
    pub report: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PageLoop {
    pub id: String,
    pub name: String,
    pub goal: String,
    pub isolation_mode: IsolationMode,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sandbox_profile: Option<String>,
    pub schedule_paused: bool,
    pub pause_source: Option<String>,
    pub pause_reason: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PageRun {
    pub id: String,
    pub number: i64,
    pub pursuit_id: String,
    pub phase: String,
    pub outcome: Option<String>,
    pub verdict: Option<String>,
    pub isolation_mode: IsolationMode,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sandbox_profile: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sandbox_image_digest: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sandbox_container_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sandbox_export_state: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sandbox_patch_path: Option<String>,
    pub started_at_ms: Option<i64>,
    pub ended_at_ms: Option<i64>,
    /// The Run that resumed this pursuit, when a person already did.
    pub resumed_by: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PagePause {
    pub code: String,
    pub title: String,
    pub happened: String,
    pub issue: String,
    pub next: String,
    pub detail: Option<String>,
    pub occurred_at_ms: Option<i64>,
    pub awaiting_input: bool,
    /// The agent's own question, when it asked one.
    pub question: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PageEvent {
    pub at_ms: i64,
    pub kind: String,
    pub code: Option<String>,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PageWorkspace {
    pub thread_id: String,
    pub conversation_id: Option<String>,
    pub branch: String,
    pub archived: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PageResume {
    pub allowed: bool,
    /// `not_paused`, `loop_working`, `workspace_removed`, `too_close_to_next_time`,
    /// `agent_not_chosen`, or `loop_unavailable`.
    pub refusal: Option<&'static str>,
    pub message_required: bool,
}
