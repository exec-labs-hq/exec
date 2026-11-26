//! Transport-neutral delivery of advisory domain events.
//!
//! Events are UI or transport updates, not durable state. A failed delivery
//! must therefore not fail the operation that produced it. Private streams
//! carry their authorized recipient in the event scope.

use serde::Serialize;

use crate::SubscriberId;

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum EventScope {
    Everyone,
    Owner(SubscriberId),
}

pub trait EventSink: Send + Sync {
    fn publish(&self, scope: EventScope, event: &str, payload: serde_json::Value);
}

/// Serializes a payload at the event boundary.
///
/// Sinks receive exactly one representation, preventing transport adapters
/// from accidentally changing the established event wire shape.
pub fn emit<S: Serialize>(sink: &dyn EventSink, scope: EventScope, event: &str, payload: S) {
    match serde_json::to_value(payload) {
        Ok(payload) => sink.publish(scope, event, payload),
        Err(error) => {
            tracing::warn!(target: "events", event, kind = ?error.classify(), "could not serialize event")
        }
    }
}

/// A headless or test host that intentionally drops advisory updates.
#[derive(Default)]
pub struct NullEventSink;

impl EventSink for NullEventSink {
    fn publish(&self, _: EventScope, _: &str, _: serde_json::Value) {}
}

/// Placeholder for M6's authenticated, bounded socket event queues.
///
/// It is deliberately harmless: an unavailable future transport must not
/// crash or block a domain operation.
#[derive(Default)]
pub struct WireEventSink;

impl EventSink for WireEventSink {
    fn publish(&self, _: EventScope, _: &str, _: serde_json::Value) {}
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use super::*;

    #[derive(Default)]
    struct RecordingEventSink(Mutex<Vec<(EventScope, String, serde_json::Value)>>);

    impl EventSink for RecordingEventSink {
        fn publish(&self, scope: EventScope, event: &str, payload: serde_json::Value) {
            self.0
                .lock()
                .expect("recording sink lock")
                .push((scope, event.to_owned(), payload));
        }
    }

    #[test]
    fn owner_scope_preserves_the_authorized_subscriber() {
        let owner = SubscriberId::from_authorized_host_id("console".to_owned());
        let sink = RecordingEventSink::default();

        emit(
            &sink,
            EventScope::Owner(owner.clone()),
            "pty-data-terminal-1",
            "YWJj",
        );

        assert_eq!(
            *sink.0.lock().expect("recording sink lock"),
            vec![(
                EventScope::Owner(owner),
                "pty-data-terminal-1".to_owned(),
                serde_json::Value::String("YWJj".to_owned()),
            )]
        );
    }
}
