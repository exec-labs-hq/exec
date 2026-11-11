//! The shapes the voice digest returns, and the small text helpers that keep every field bounded.

use serde::Serialize;

pub(super) const REQUEST_MAX: usize = 160;
pub(super) const NOTE_MAX: usize = 240;
pub(super) const STEP_MAX: usize = 60;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum DigestState {
    Working,
    NeedsApproval,
    NeedsAnswer,
    Done,
    Failed,
    Stopped,
    Unknown,
}

impl DigestState {
    pub(super) fn is_open(self) -> bool {
        matches!(
            self,
            Self::Working | Self::NeedsApproval | Self::NeedsAnswer
        )
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskDigest {
    pub conversation_id: String,
    /// `Tasks`, or the project's name.
    #[serde(rename = "where")]
    pub where_: String,
    pub title: String,
    pub agent: String,
    /// The latest request in the chat, and the first one when it is a different request.
    pub request: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub first_request: Option<String>,
    pub state: DigestState,
    pub started_ago: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub running_for: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub finished_ago: Option<String>,
    /// How long the agent has said and done nothing, while the task is open. A long quiet may mean stuck.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub quiet_for: Option<String>,
    pub steps_done: i64,
    /// The last few steps, oldest first.
    pub recent_steps: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub latest_note: Option<String>,
    #[serde(skip)]
    pub(super) updated_at: i64,
}

pub struct DigestQuery<'a> {
    pub user_id: &'a str,
    /// What the person said the task is about. Matched against project, title, agent and requests.
    pub about: Option<&'a str>,
    pub limit: usize,
    pub now: i64,
    /// Conversations the agent is running a turn for right now. An open turn outside it has no one running it.
    pub running_conversations: &'a [String],
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DigestPage {
    pub tasks: Vec<TaskDigest>,
    /// False when `about` matched nothing, so every recent task is offered instead of none.
    pub about_matched: bool,
}

/// One line of plain text: control characters and runs of space removed, cut to `max` characters.
pub(super) fn clip(text: &str, max: usize) -> String {
    let flat: String = text
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    if flat.chars().count() <= max {
        return flat;
    }
    let mut cut: String = flat.chars().take(max.saturating_sub(1)).collect();
    cut.truncate(cut.trim_end().len());
    cut.push('…');
    cut
}

pub(super) fn age(seconds: i64) -> String {
    let seconds = seconds.max(0);
    let unit = |n: i64, name: &str| format!("{n} {name}{}", if n == 1 { "" } else { "s" });
    match seconds {
        0..=59 => unit(seconds, "second"),
        60..=3_599 => unit(seconds / 60, "minute"),
        3_600..=86_399 => unit(seconds / 3_600, "hour"),
        _ => unit(seconds / 86_400, "day"),
    }
}

pub(super) fn step_label(kind: &str, payload: Option<&str>) -> String {
    let named = payload
        .and_then(|json| serde_json::from_str::<serde_json::Value>(json).ok())
        .and_then(|value| {
            value
                .get("label")
                .and_then(|l| l.as_str())
                .map(|l| clip(l, STEP_MAX))
        })
        .filter(|label| !label.is_empty());
    named.unwrap_or_else(|| {
        match kind {
            "approval_request" => "waiting for approval",
            "question" => "has a question",
            "error" => "error",
            _ => "step",
        }
        .to_string()
    })
}
