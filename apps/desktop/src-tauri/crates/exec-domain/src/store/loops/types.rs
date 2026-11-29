use serde::Serialize;

use super::super::runs::RunListPage;
use crate::loops::settings::IsolationMode;
use crate::loops::LoopSlug;

#[path = "schedule_types.rs"]
mod schedule_types;

pub use schedule_types::{
    CreateLoop, LoopSchedule, LoopScheduleAdmission, LoopScheduleSkipReason, LoopScheduleUpdate,
    MissedLoopOccurrence,
};

#[derive(Debug, Clone)]
pub struct CreateUnscheduledLoop<'a> {
    pub id: &'a str,
    pub user_id: &'a str,
    pub organization_id: &'a str,
    pub repository_id: &'a str,
    pub slug: &'a LoopSlug,
    pub name: &'a str,
    pub goal: &'a str,
    pub now_ms: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LoopRecord {
    pub id: String,
    pub user_id: String,
    pub organization_id: String,
    pub repository_id: String,
    pub slug: LoopSlug,
    pub name: String,
    pub goal: String,
    pub isolation_mode: IsolationMode,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sandbox_profile: Option<String>,
    pub version: i64,
    pub created_at_ms: i64,
    pub updated_at_ms: i64,
    pub archived_at_ms: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LoopDetail {
    #[serde(rename = "loop")]
    pub loop_record: LoopRecord,
    pub runs: RunListPage,
}
