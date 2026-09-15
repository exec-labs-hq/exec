use serde::Serialize;

/// Keep the declaration out of Git status and code review.
pub const CURRENT_TASK_IGNORE_RULE: &str = "plans/*/progress/current-task";
pub const MAX_DECLARATION_BYTES: u64 = 2 * 1024;
pub const MAX_NOTE_SCALARS: usize = 240;
pub const CURRENT_TASK_FILE: &str = "current-task";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum DeclaredStatus {
    Working,
    Blocked,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CurrentTaskDeclaration {
    pub exec_task_id: String,
    pub status: DeclaredStatus,
    pub note: Option<String>,
    pub digest: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CurrentTaskRead {
    pub declaration: Option<CurrentTaskDeclaration>,
    pub reason: Option<&'static str>,
}

impl CurrentTaskRead {
    pub fn absent() -> Self {
        Self {
            declaration: None,
            reason: None,
        }
    }

    pub fn rejected(reason: &'static str) -> Self {
        Self {
            declaration: None,
            reason: Some(reason),
        }
    }
}
