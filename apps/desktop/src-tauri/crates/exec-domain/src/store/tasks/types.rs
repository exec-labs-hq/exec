use serde::Serialize;

use super::super::conversations::ConversationListActivity;

pub const TASK_PAGE_LIMIT: i64 = 100;
pub const TASK_PAGE_DEFAULT: i64 = 50;
pub const TASK_CURSOR_PREFIX: &str = "v1";
pub const TASK_CURSOR_ID_LIMIT: usize = 128;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TaskSummary {
    pub conversation_id: String,
    pub scope_id: String,
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub purpose: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub appearance: Option<super::appearance::PersonalAppearance>,
    pub harness_display_name: Option<String>,
    pub model_display_name: Option<String>,
    pub state: ConversationListActivity,
    pub updated_at: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub archived_at: Option<i64>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TaskPage {
    pub scope_id: String,
    pub tasks: Vec<TaskSummary>,
    pub next_cursor: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TaskCursor {
    pub(super) updated_at: i64,
    pub(super) conversation_id: String,
}

impl TaskCursor {
    pub fn encode(&self) -> String {
        format!(
            "{TASK_CURSOR_PREFIX}:{}:{}",
            self.updated_at, self.conversation_id
        )
    }

    pub fn decode(value: &str) -> Result<Self, String> {
        let invalid = || "Task cursor is malformed".to_string();
        let mut parts = value.splitn(3, ':');
        if parts.next() != Some(TASK_CURSOR_PREFIX) {
            return Err(invalid());
        }
        let updated_at = parts
            .next()
            .ok_or_else(invalid)?
            .parse()
            .map_err(|_| invalid())?;
        let conversation_id = parts.next().ok_or_else(invalid)?;
        if conversation_id.is_empty() || conversation_id.len() > TASK_CURSOR_ID_LIMIT {
            return Err(invalid());
        }
        Ok(Self {
            updated_at,
            conversation_id: conversation_id.to_string(),
        })
    }
}
