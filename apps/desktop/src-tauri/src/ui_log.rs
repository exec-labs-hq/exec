//! Receives renderer log lines so a webview fault lands in the same log file as
//! native ones. A webview console is invisible to a beta tester and lost on
//! restart; this makes it supportable.
//!
//! The renderer is an untrusted caller of this command: every field is bounded
//! and shape-checked, only warnings and errors are accepted, and a burst is
//! throttled so a render loop cannot flood the disk.

use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

mod catalog;

use catalog::{is_command, is_in, CODES, COMPONENTS, ERROR_NAMES, EVENTS, SCOPES, STEPS};

const WINDOW: Duration = Duration::from_secs(10);
const MAX_PER_WINDOW: u32 = 100;

#[derive(Debug, Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum UiLevel {
    Warn,
    Error,
}

/// The only fields that may be persisted. Tokens are short identifiers; anything
/// else is refused rather than written.
#[derive(Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct UiLogFields {
    #[serde(skip_serializing_if = "Option::is_none")]
    scope: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    step: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    command: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    code: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error_code: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    retryable: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    timeout_ms: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    retained: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    line: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    column: Option<u32>,
}

impl UiLogFields {
    /// Keeps only values from the native vocabularies; an unknown string is dropped.
    fn approved(mut self) -> Self {
        let keep = |value: &mut Option<String>, ok: &dyn Fn(&str) -> bool| {
            if value.as_deref().is_some_and(|v| !ok(v)) {
                *value = None;
            }
        };
        keep(&mut self.scope, &|v| is_in(SCOPES, v));
        keep(&mut self.step, &|v| is_in(STEPS, v));
        keep(&mut self.command, &is_command);
        keep(&mut self.code, &|v| is_in(CODES, v));
        keep(&mut self.error_name, &|v| is_in(ERROR_NAMES, v));
        keep(&mut self.error_code, &|v| is_in(CODES, v));
        self
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct UiLogEvent {
    level: UiLevel,
    component: String,
    event: String,
    fields: Option<UiLogFields>,
}

fn message_for(event: &str) -> Option<&'static str> {
    EVENTS.iter().find(|(id, _)| *id == event).map(|(_, m)| *m)
}

/// Counts events per fixed window. Returns `Some(true)` for the first event
/// dropped in a window (so the throttle itself is logged once), `Some(false)`
/// for later drops, and `None` when the event is admitted.
struct Throttle {
    window_started: Instant,
    count: u32,
}

impl Throttle {
    fn admit(&mut self, now: Instant) -> Option<bool> {
        if now.duration_since(self.window_started) >= WINDOW {
            self.window_started = now;
            self.count = 0;
        }
        self.count += 1;
        match self.count {
            count if count <= MAX_PER_WINDOW => None,
            count => Some(count == MAX_PER_WINDOW + 1),
        }
    }
}

static THROTTLE: Mutex<Option<Throttle>> = Mutex::new(None);

fn valid(event: &UiLogEvent) -> bool {
    COMPONENTS.contains(&event.component.as_str()) && message_for(&event.event).is_some()
}

fn should_admit(is_primary: bool, event: &UiLogEvent) -> bool {
    is_primary && valid(event)
}

#[tauri::command]
pub fn ui_log<R: tauri::Runtime>(webview: crate::ui_webview::CallerWebview<R>, event: UiLogEvent) {
    if !should_admit(crate::ui_webview::is_primary(&webview), &event) {
        return;
    }
    let verdict = {
        let mut guard = THROTTLE
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let throttle = guard.get_or_insert_with(|| Throttle {
            window_started: Instant::now(),
            count: 0,
        });
        throttle.admit(Instant::now())
    };
    match verdict {
        None => emit(event),
        Some(true) => tracing::warn!(target: "ui", "renderer log throttled; excess events dropped"),
        Some(false) => {}
    }
}

fn emit(mut event: UiLogEvent) {
    let Some(message) = message_for(&event.event) else {
        return;
    };
    let fields = event
        .fields
        .take()
        .map(UiLogFields::approved)
        .and_then(|fields| serde_json::to_string(&fields).ok())
        .filter(|json| json != "{}");
    match (&event.level, fields.as_deref()) {
        (UiLevel::Warn, Some(fields)) => {
            tracing::warn!(target: "ui", component = %event.component, fields, "{}", message)
        }
        (UiLevel::Warn, None) => {
            tracing::warn!(target: "ui", component = %event.component, "{}", message)
        }
        (UiLevel::Error, Some(fields)) => {
            tracing::error!(target: "ui", component = %event.component, fields, "{}", message)
        }
        (UiLevel::Error, None) => {
            tracing::error!(target: "ui", component = %event.component, "{}", message)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn event(component: &str, id: &str) -> UiLogEvent {
        UiLogEvent {
            level: UiLevel::Warn,
            component: component.into(),
            event: id.into(),
            fields: None,
        }
    }

    #[test]
    fn accepts_a_known_event_from_a_known_component() {
        assert!(valid(&event("pane-fault", "pane_fault")));
    }

    #[test]
    fn rejects_unknown_components_and_events() {
        assert!(!valid(&event("sentinel-component", "pane_fault")));
        assert!(!valid(&event("pane-fault", "sentinel free text")));
    }

    #[test]
    fn token_shaped_values_outside_the_vocabularies_are_dropped() {
        let mut with_fields = event("ipc", "ipc_command_failed");
        with_fields.fields = Some(UiLogFields {
            command: Some("sentinel_command".into()),
            code: Some("sentinel_code".into()),
            error_name: Some("SentinelError".into()),
            scope: Some("sentinel-scope".into()),
            step: Some("sentinel-step".into()),
            error_code: Some("sentinel_code".into()),
            retryable: Some(false),
            ..Default::default()
        });
        let lines = exec_runtime_logging::capture_json_lines("app", || emit(with_fields));
        assert_eq!(lines[0]["msg"], "command failed");
        assert_eq!(lines[0]["fields"], r#"{"retryable":false}"#);
        assert!(!lines[0].to_string().contains("sentinel"));
    }

    #[test]
    fn approved_vocabulary_values_are_kept() {
        let mut ok = event("ipc", "ipc_command_failed");
        ok.fields = Some(UiLogFields {
            command: Some("ui_log".into()),
            code: Some("timeout".into()),
            ..Default::default()
        });
        let lines = exec_runtime_logging::capture_json_lines("app", || emit(ok));
        assert_eq!(
            lines[0]["fields"],
            r#"{"command":"ui_log","code":"timeout"}"#
        );
    }

    #[test]
    fn wire_rejects_free_text_messages_and_unapproved_fields() {
        let text: Result<UiLogEvent, _> = serde_json::from_str(
            r#"{"level":"warn","component":"ipc","event":"unspecified","message":"sentinel"}"#,
        );
        assert!(text.is_err());
        let extra: Result<UiLogEvent, _> = serde_json::from_str(
            r#"{"level":"warn","component":"ipc","event":"unspecified","fields":{"note":"sentinel"}}"#,
        );
        assert!(extra.is_err());
        let info: Result<UiLogEvent, _> =
            serde_json::from_str(r#"{"level":"info","component":"ipc","event":"unspecified"}"#);
        assert!(info.is_err());
    }

    #[test]
    fn throttle_admits_a_burst_then_drops_and_reports_once_then_recovers() {
        let start = Instant::now();
        let mut throttle = Throttle {
            window_started: start,
            count: 0,
        };
        for _ in 0..MAX_PER_WINDOW {
            assert_eq!(throttle.admit(start), None);
        }
        assert_eq!(throttle.admit(start), Some(true));
        assert_eq!(throttle.admit(start), Some(false));
        assert_eq!(throttle.admit(start + WINDOW), None);
    }

    #[test]
    fn rejects_non_primary_webviews() {
        let valid_event = event("browser", "pane_fault");
        assert!(should_admit(true, &valid_event));
        assert!(!should_admit(false, &valid_event));
    }

    #[test]
    fn persists_only_the_native_message_and_approved_fields() {
        let without_fields = event("browser", "pane_fault");
        let mut with_fields = event("ipc", "ipc_command_failed");
        with_fields.level = UiLevel::Error;
        with_fields.fields = Some(UiLogFields {
            code: Some("unavailable".into()),
            retryable: Some(true),
            ..Default::default()
        });

        let lines = exec_runtime_logging::capture_json_lines("app", || {
            emit(without_fields);
            emit(with_fields);
        });
        assert_eq!(lines.len(), 2);
        assert_eq!(lines[0]["component"], "ui/browser");
        assert_eq!(lines[0]["msg"], "pane fault");
        assert_eq!(lines[0]["level"], "WARN");
        assert!(lines[0].get("fields").is_none());

        assert_eq!(lines[1]["component"], "ui/ipc");
        assert_eq!(lines[1]["msg"], "command failed");
        assert_eq!(lines[1]["level"], "ERROR");
        assert_eq!(
            lines[1]["fields"],
            r#"{"code":"unavailable","retryable":true}"#
        );
    }
}
