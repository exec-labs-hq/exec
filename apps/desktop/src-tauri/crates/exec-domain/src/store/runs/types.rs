use serde::Serialize;

use crate::runs::{RunOutcome, RunPhase};

#[derive(Debug, Clone)]
pub struct NewRun<'a> {
    pub id: &'a str,
    pub loop_id: &'a str,
    pub user_id: &'a str,
    pub thread_id: &'a str,
    pub parent_conversation_id: Option<&'a str>,
    pub trigger: RunTrigger,
    pub phase: RunPhase,
    pub brief_snapshot: &'a str,
    pub max_run_seconds: i64,
    pub report_timestamp_ms: i64,
    pub now_ms: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum RunTrigger {
    Chat,
    Schedule,
    Manual,
    External,
}

impl RunTrigger {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Chat => "chat",
            Self::Schedule => "schedule",
            Self::Manual => "manual",
            Self::External => "external_mcp",
        }
    }

    pub(crate) fn parse(value: &str) -> Result<Self, String> {
        match value {
            "chat" => Ok(Self::Chat),
            "schedule" => Ok(Self::Schedule),
            "manual" => Ok(Self::Manual),
            "external_mcp" => Ok(Self::External),
            _ => Err("invalid Run trigger".to_string()),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunRecord {
    pub id: String,
    pub loop_id: Option<String>,
    pub pursuit_id: Option<String>,
    pub verdict: Option<String>,
    pub verdict_summary: Option<String>,
    #[serde(skip)]
    pub loop_version: Option<i64>,
    pub user_id: String,
    pub organization_id: String,
    pub repository_id: Option<String>,
    pub attempt_no: i64,
    pub trigger: RunTrigger,
    pub thread_id: Option<String>,
    pub parent_conversation_id: Option<String>,
    pub reseat_count: i64,
    pub phase: RunPhase,
    pub outcome: Option<RunOutcome>,
    pub brief_snapshot: String,
    pub max_run_seconds: i64,
    pub report_timestamp_ms: i64,
    pub scheduled_for_ms: Option<i64>,
    pub deadline_at_ms: Option<i64>,
    pub started_at_ms: Option<i64>,
    pub ended_at_ms: Option<i64>,
    pub version: i64,
    pub created_at_ms: i64,
    pub updated_at_ms: i64,
}

/// One stable keyset position in a Loop's Run history ordered by newest attempt first.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RunCursor {
    pub attempt_no: i64,
    pub run_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunListPage {
    pub items: Vec<RunListItem>,
    pub next_cursor: Option<String>,
}

/// Run history projects attention state alongside the underlying Run.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunListItem {
    #[serde(flatten)]
    pub run: RunRecord,
    pub waiting_on_person: bool,
}
