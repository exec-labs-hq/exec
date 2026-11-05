//! Saved presentation shared by the inbox and native helper. No live process text crosses delivery.
use super::NotificationWrite;
use crate::loops::sanitize::sanitize_error;

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DisplaySnapshot {
    /// The operating-system banner's title. Fixed copy, never a person's words.
    pub title: String,
    pub inbox_body: String,
    pub native_body: String,
    /// The inbox row's own title when it differs from the banner's, such as the
    /// name of the task the notice is about.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub inbox_title: Option<String>,
    /// The inbox row's state in a word or two, shown beside the producer.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
}
impl DisplaySnapshot {
    pub fn from_saved(params: &str) -> Option<Self> {
        serde_json::from_str::<serde_json::Value>(params)
            .ok()
            .and_then(|value| serde_json::from_value(value.get("display")?.clone()).ok())
    }
}
pub(super) fn saved_params(write: &NotificationWrite) -> Result<String, String> {
    if write.kind.starts_with("personal.") {
        return super::personal_display::saved_params(write);
    }
    if !write.kind.starts_with("loops.") {
        return Ok(write.params.clone());
    }
    let mut params: serde_json::Value =
        serde_json::from_str(&write.params).map_err(|_| "Notification detail is invalid.")?;
    if !params.is_object() {
        return Err("Notification detail is invalid.".into());
    }
    let text = |key: &str| {
        params
            .get(key)
            .and_then(serde_json::Value::as_str)
            .unwrap_or("")
    };
    let label = [text("loopName"), text("label")]
        .into_iter()
        .find(|value| !value.is_empty())
        .unwrap_or("Loop");
    let title = if !text("title").is_empty() {
        text("title").to_string()
    } else {
        match write.kind.as_str() {
            "loops.engine.unhealthy" => "Loops need a restart".into(),
            "loops.run.missed" => format!("{label} missed scheduled times"),
            "loops.run.ready" => format!("{label} finished"),
            _ => format!("{label} needs you"),
        }
    };
    let body = if !text("issue").is_empty() {
        format!("{} {}", text("issue"), text("next"))
    } else {
        match write.kind.as_str() {
            "loops.engine.unhealthy" => {
                "Exec could not check Loops after several attempts. Restart Exec to try again."
                    .into()
            }
            "loops.run.missed" => "Open this Loop to review its schedule.".into(),
            "loops.run.ready" => "The report is ready. Open the Run to read it.".into(),
            "loops.run.time_limit" => {
                "The pursuit reached its time limit. Open the Run to review it.".into()
            }
            _ => "Open the Run to review the issue and continue.".into(),
        }
    };
    let home = std::env::var("HOME").ok();
    let display = DisplaySnapshot {
        title: sanitize_error(&title, home.as_deref(), 120),
        inbox_body: sanitize_error(&body, home.as_deref(), 400),
        native_body: sanitize_error(&body, home.as_deref(), 120),
        inbox_title: None,
        label: None,
    };
    params["display"] =
        serde_json::to_value(display).map_err(|_| "Notification detail is invalid.")?;
    let saved = params.to_string();
    if saved.len() > 4096 {
        return Err("That notification carries too much detail.".into());
    }
    Ok(saved)
}
