//! Saved copy for personal task notices.
//!
//! Fixed sentences only. A worker's own words, titles and paths never reach an
//! inbox row or an operating-system banner.
use super::display::DisplaySnapshot;
use super::NotificationWrite;

pub(super) fn saved_params(write: &NotificationWrite) -> Result<String, String> {
    let mut params: serde_json::Value =
        serde_json::from_str(&write.params).map_err(|_| "Notification detail is invalid.")?;
    if !params.is_object() {
        return Err("Notification detail is invalid.".into());
    }
    let (title, body) = match write.kind.as_str() {
        "personal.work.needs_answer" => (
            "A task needs your answer",
            "Open the chat to read the question and reply.",
        ),
        "personal.work.failed" => (
            "Some work did not finish",
            "Open the chat to see what happened and choose what to do next.",
        ),
        _ => ("Work finished", "Open the chat to see the outcome."),
    };
    params["display"] = serde_json::to_value(DisplaySnapshot {
        title: title.into(),
        inbox_body: body.into(),
        native_body: body.into(),
    })
    .map_err(|_| "Notification detail is invalid.")?;
    Ok(params.to_string())
}
