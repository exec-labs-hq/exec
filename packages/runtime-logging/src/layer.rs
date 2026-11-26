//! One JSON object per event, written with a single `write_all` so concurrent
//! writers never interleave inside a line.

use std::fmt;
use std::io::Write;

use serde_json::{Map, Value};
use tracing::field::{Field, Visit};
use tracing::{Event, Level, Subscriber};
use tracing_subscriber::fmt::MakeWriter;
use tracing_subscriber::layer::Context;
use tracing_subscriber::Layer;

const REDACTED: &str = "[REDACTED]";
/// A single field larger than this is cut, so one bad call site cannot write an
/// unbounded line.
const MAX_VALUE_BYTES: usize = 4096;
const SENSITIVE: [&str; 7] = [
    "authorization",
    "cookie",
    "token",
    "secret",
    "password",
    "apikey",
    "signature",
];

pub(crate) struct JsonLayer<W> {
    service: &'static str,
    writer: W,
}

impl<W> JsonLayer<W> {
    pub(crate) fn new(service: &'static str, writer: W) -> Self {
        Self { service, writer }
    }
}

impl<S, W> Layer<S> for JsonLayer<W>
where
    S: Subscriber,
    W: for<'a> MakeWriter<'a> + 'static,
{
    fn on_event(&self, event: &Event<'_>, _ctx: Context<'_, S>) {
        let mut visitor = FieldVisitor::default();
        event.record(&mut visitor);
        let mut line = visitor.fields;
        // Core keys are written last so a call site cannot spoof them.
        let metadata = event.metadata();
        let target = metadata.target();
        let component = match visitor.subcomponent.as_deref() {
            Some(sub) if !sub.is_empty() && matches!(target, "ui" | "studio-host") => {
                format!("{target}/{sub}")
            }
            _ => target.to_owned(),
        };
        line.insert(
            "time".into(),
            chrono::Utc::now()
                .to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
                .into(),
        );
        line.insert("level".into(), level_name(metadata.level()).into());
        line.insert("service".into(), self.service.into());
        line.insert("component".into(), component.into());
        line.insert("msg".into(), visitor.message.into());

        let Ok(mut bytes) = serde_json::to_vec(&Value::Object(line)) else {
            return;
        };
        bytes.push(b'\n');
        // A failed write must never fail the caller, so the error is dropped.
        let _ = self.writer.make_writer().write_all(&bytes);
    }
}

fn level_name(level: &Level) -> &'static str {
    match *level {
        Level::ERROR => "ERROR",
        Level::WARN => "WARN",
        Level::INFO => "INFO",
        Level::DEBUG => "DEBUG",
        Level::TRACE => "TRACE",
    }
}

#[derive(Default)]
struct FieldVisitor {
    message: String,
    subcomponent: Option<String>,
    fields: Map<String, Value>,
}

impl FieldVisitor {
    fn put(&mut self, field: &Field, value: Value) {
        let name = field.name();
        if matches!(name, "component" | "subcomponent") {
            if let Some(text) = value.as_str() {
                self.subcomponent = Some(text.to_owned());
            }
            if name == "subcomponent" {
                return;
            }
        }
        if is_sensitive(name) {
            self.fields.insert(name.into(), REDACTED.into());
        } else {
            self.fields.insert(name.into(), value);
        }
    }
}

impl Visit for FieldVisitor {
    fn record_str(&mut self, field: &Field, value: &str) {
        if field.name() == "message" {
            self.message = truncate(value);
        } else {
            self.put(field, truncate(value).into());
        }
    }
    fn record_i64(&mut self, field: &Field, value: i64) {
        self.put(field, value.into());
    }
    fn record_u64(&mut self, field: &Field, value: u64) {
        self.put(field, value.into());
    }
    fn record_bool(&mut self, field: &Field, value: bool) {
        self.put(field, value.into());
    }
    fn record_f64(&mut self, field: &Field, value: f64) {
        self.put(field, value.into());
    }
    fn record_debug(&mut self, field: &Field, value: &dyn fmt::Debug) {
        let text = truncate(&format!("{value:?}"));
        if field.name() == "message" {
            self.message = text;
        } else {
            self.put(field, text.into());
        }
    }
}

fn is_sensitive(name: &str) -> bool {
    // Separators are dropped so `apiKey`, `api_key` and `api-key` agree.
    let lower: String = name
        .chars()
        .filter(|c| *c != '_' && *c != '-')
        .map(|c| c.to_ascii_lowercase())
        .collect();
    SENSITIVE.iter().any(|key| lower.contains(key))
}

fn truncate(value: &str) -> String {
    if value.len() <= MAX_VALUE_BYTES {
        return value.to_owned();
    }
    let mut end = MAX_VALUE_BYTES;
    while !value.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}...[truncated]", &value[..end])
}

#[derive(Clone, Default)]
struct Capture(std::sync::Arc<std::sync::Mutex<Vec<u8>>>);

impl Write for Capture {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        self.0
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .extend_from_slice(bytes);
        Ok(bytes.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

impl<'a> MakeWriter<'a> for Capture {
    type Writer = Capture;
    fn make_writer(&'a self) -> Self::Writer {
        self.clone()
    }
}

/// Runs `emit` under a scoped `JsonLayer` subscriber and returns the parsed JSON log lines.
pub fn capture_json_lines(service: &'static str, emit: impl FnOnce()) -> Vec<Value> {
    use tracing_subscriber::layer::SubscriberExt;
    let sink = Capture::default();
    let subscriber = tracing_subscriber::registry().with(JsonLayer::new(service, sink.clone()));
    tracing::subscriber::with_default(subscriber, emit);
    let bytes = sink
        .0
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .clone();
    let text = String::from_utf8(bytes).unwrap_or_default();
    text.lines()
        .filter_map(|line| serde_json::from_str(line).ok())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn capture(emit: impl FnOnce()) -> Vec<Value> {
        capture_json_lines("test", emit)
    }
    #[test]
    fn writes_core_keys_and_typed_fields() {
        let lines = capture(
            || tracing::warn!(target: "auth", attempt = 2u64, retryable = true, "sign-in failed"),
        );
        let line = &lines[0];
        assert_eq!(line["msg"], "sign-in failed");
        assert_eq!(line["level"], "WARN");
        assert_eq!(line["service"], "test");
        assert_eq!(line["component"], "auth");
        assert_eq!(line["attempt"], 2);
        assert_eq!(line["retryable"], true);
        assert!(line["time"].as_str().unwrap().ends_with('Z'));
    }

    #[test]
    fn redacts_sensitive_field_names() {
        let lines = capture(|| {
            tracing::info!(
                session_token = "abc",
                Authorization = "Bearer x",
                webhook_signature = "sig123",
                "x-api-key" = "key456",
                apiKey = "camel789",
                route = "/a",
                "x"
            )
        });
        let text = lines[0].to_string();
        assert!(
            !text.contains("abc")
                && !text.contains("Bearer x")
                && !text.contains("sig123")
                && !text.contains("key456")
                && !text.contains("camel789"),
            "{text}"
        );
        assert_eq!(lines[0]["route"], "/a");
    }

    #[test]
    fn call_site_cannot_spoof_core_keys() {
        let lines = capture(|| {
            tracing::info!(
                target: "auth",
                service = "evil",
                level = "DEBUG",
                component = "evil",
                "x"
            )
        });
        assert_eq!(lines[0]["service"], "test");
        assert_eq!(lines[0]["level"], "INFO");
        assert_eq!(lines[0]["component"], "auth");
    }

    #[test]
    fn formats_forwarded_ui_and_studio_host_subcomponents() {
        let lines = capture(|| {
            tracing::warn!(target: "ui", component = "browser", "render failed");
            tracing::error!(target: "studio-host", subcomponent = "canvas", "host fault");
        });
        assert_eq!(lines[0]["component"], "ui/browser");
        assert_eq!(lines[1]["component"], "studio-host/canvas");
        assert!(lines[1].get("subcomponent").is_none());
    }

    #[test]
    fn oversized_values_are_truncated_on_a_char_boundary() {
        let big = "é".repeat(MAX_VALUE_BYTES);
        let lines = capture(|| tracing::info!(payload = %big, "x"));
        let value = lines[0]["payload"].as_str().unwrap();
        assert!(value.ends_with("...[truncated]") && value.len() < MAX_VALUE_BYTES + 32);
    }
}
