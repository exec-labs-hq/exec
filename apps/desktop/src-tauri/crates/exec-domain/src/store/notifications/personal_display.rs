//! Saved copy for personal task notices.
//!
//! The operating-system banner can appear on a locked or shared screen, so it
//! keeps fixed sentences and never carries a person's or a worker's words. The
//! inbox is inside Exec, where those words are the point: a row names its task
//! and says what is being asked, reported, or why it stopped. Every word shown
//! there passes the same redaction and bound as any other observed text.
use super::display::DisplaySnapshot;
use super::NotificationWrite;
use crate::loops::sanitize::sanitize_error;

pub(super) const TITLE_MAX: usize = 80;
pub(super) const BODY_MAX: usize = 240;

/// Names written before a chat has a real one, which say nothing about the task.
fn is_placeholder(title: &str) -> bool {
    let title = title.trim();
    title.is_empty() || title.eq_ignore_ascii_case("new chat") || title.starts_with("Attached ")
}

/// What a row calls its task: the chat's own name, else the delegated work's,
/// else nothing, so the row falls back to its fixed title instead of a placeholder.
pub(super) fn task_title(chat: &str, work: &str) -> String {
    [chat, work]
        .into_iter()
        .find(|title| !is_placeholder(title))
        .unwrap_or_default()
        .to_string()
}

/// Take a raw text field out of `params`, so it is stored once, cleaned and
/// bounded, in the saved display.
fn take_clean(params: &mut serde_json::Value, key: &str, max: usize) -> Option<String> {
    let raw = params.as_object_mut()?.remove(key)?;
    let text = clean(raw.as_str()?, max);
    (!text.is_empty()).then_some(text)
}

/// Redact and bound observed text. The producer applies it before the raw
/// size gate; the display applies it again, which changes nothing.
pub(super) fn clean(raw: &str, max: usize) -> String {
    let home = std::env::var("HOME").ok();
    sanitize_error(raw, home.as_deref(), max)
}

/// Why work stopped, in words that need no code to read. An unknown code is
/// still a failure, said plainly.
fn failure_cause(code: Option<&str>) -> &'static str {
    match code {
        Some("rate_limited") => "This agent reached its usage limit for now.",
        Some("app_restart" | "interrupted_before_start") => "Exec restarted before this finished.",
        Some("agent_unavailable") => "This agent is not available right now.",
        Some("dependency_failed") => "Earlier work did not finish, so this could not start.",
        Some("terminated_by_signal") => "This was interrupted before it finished.",
        _ => "Something went wrong. Open the chat to try again.",
    }
}

pub(super) fn saved_params(write: &NotificationWrite) -> Result<String, String> {
    let mut params: serde_json::Value =
        serde_json::from_str(&write.params).map_err(|_| "Notification detail is invalid.")?;
    if !params.is_object() {
        return Err("Notification detail is invalid.".into());
    }
    let task = take_clean(&mut params, "title", TITLE_MAX);
    let question = take_clean(&mut params, "question", BODY_MAX);
    let summary = take_clean(&mut params, "summary", BODY_MAX);
    let failure = params
        .get("failureCode")
        .and_then(serde_json::Value::as_str);
    let (title, banner, label, inbox, fallback_title) = match write.kind.as_str() {
        "personal.work.needs_answer" => (
            "A task needs your answer",
            "Open the chat to read the question and reply.",
            Some("Needs your answer"),
            question.unwrap_or_else(|| "Open the chat to read the question and reply.".into()),
            None::<&str>,
        ),
        "personal.work.failed" => (
            "Some work did not finish",
            "Open the chat to see what happened and choose what to do next.",
            Some("Failed"),
            failure_cause(failure).into(),
            None,
        ),
        _ => (
            "Work finished",
            "Open the chat to see the outcome.",
            // The words are the outcome. A state label would only repeat it.
            None,
            summary.unwrap_or_else(|| "Open the chat to see the outcome.".into()),
            // An unnamed task's row is still titled, without saying how it ended.
            Some("Task update"),
        ),
    };
    params["display"] = serde_json::to_value(DisplaySnapshot {
        title: title.into(),
        inbox_body: inbox,
        native_body: banner.into(),
        inbox_title: task.or_else(|| fallback_title.map(Into::into)),
        label: label.map(Into::into),
    })
    .map_err(|_| "Notification detail is invalid.")?;
    Ok(params.to_string())
}

#[cfg(test)]
mod tests {
    use super::failure_cause;

    // These closed causes also appear in UI tasks/__tests__/personal-failure-copy.test.ts.
    // The next action is surface-specific; the cause itself stays the same.
    #[test]
    fn failure_causes_match_the_personal_chat_copy() {
        for (code, copy) in [
            (
                "rate_limited",
                "This agent reached its usage limit for now.",
            ),
            ("app_restart", "Exec restarted before this finished."),
            (
                "interrupted_before_start",
                "Exec restarted before this finished.",
            ),
            (
                "agent_unavailable",
                "This agent is not available right now.",
            ),
            (
                "dependency_failed",
                "Earlier work did not finish, so this could not start.",
            ),
            (
                "terminated_by_signal",
                "This was interrupted before it finished.",
            ),
        ] {
            assert_eq!(failure_cause(Some(code)), copy, "{code}");
        }
    }
}
