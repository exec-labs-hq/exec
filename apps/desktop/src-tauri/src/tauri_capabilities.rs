//! Desktop implementations of the portable execution capabilities.

use tauri::{AppHandle, Emitter};

use crate::event_sink::{EventScope, EventSink};

pub(crate) struct TauriEventSink {
    app: AppHandle,
}

impl TauriEventSink {
    pub(crate) fn new(app: AppHandle) -> Self {
        Self { app }
    }
}

impl EventSink for TauriEventSink {
    fn publish(&self, scope: EventScope, event: &str, payload: serde_json::Value) {
        let result = match scope {
            EventScope::Everyone => self.app.emit(event, payload),
            EventScope::Owner(subscriber) => self.app.emit_to(subscriber.as_str(), event, payload),
        };
        if result.is_err() {
            tracing::warn!(target: "events", event, "event emit failed");
        }
    }
}
