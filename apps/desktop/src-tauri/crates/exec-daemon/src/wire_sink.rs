//! The daemon's `EventSink`: it fans domain events into per-subscriber queues.
//!
//! This is the concrete implementation of the M4 `WireEventSink` stub. It
//! honors `EventScope`: an `Owner` event reaches only that authorized
//! subscriber, while `Everyone` broadcasts. Delivery classification lets a
//! client reason about whether a gap is recoverable.

use std::sync::Arc;

use exec_domain::event_sink::{EventScope, EventSink};

use crate::subscribers::SubscriberRegistry;

pub struct DaemonEventSink {
    subscribers: Arc<SubscriberRegistry>,
}

impl DaemonEventSink {
    pub fn new(subscribers: Arc<SubscriberRegistry>) -> Self {
        Self { subscribers }
    }
}

impl EventSink for DaemonEventSink {
    fn publish(&self, scope: EventScope, event: &str, payload: serde_json::Value) {
        let delivery = classify(event);
        match scope {
            EventScope::Everyone => self
                .subscribers
                .enqueue_broadcast(event, &payload, delivery),
            EventScope::Owner(subscriber) => {
                self.subscribers
                    .enqueue_owner(subscriber.as_str(), event, payload, delivery)
            }
        }
    }
}

/// Classifies an event by how a client should treat a delivery gap.
///
/// Owner-scoped instance streams (PTY, harness) are owner streams. Durable
/// state changes can always be re-read from the Store, so a dropped
/// notification is recoverable. Everything else is best-effort telemetry.
fn classify(event: &str) -> &'static str {
    if event.starts_with("pty-") || event.starts_with("harness") {
        "owner_stream"
    } else if event.starts_with("exec://") || event.contains(":changed") {
        "durable_state"
    } else {
        "lossy_telemetry"
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use exec_domain::SubscriberId;

    #[test]
    fn owner_scope_routes_to_a_single_subscriber_queue() {
        let registry = SubscriberRegistry::new();
        let owner = registry.register("console");
        let _bystander = registry.register("other");
        let sink = DaemonEventSink::new(registry);

        sink.publish(
            EventScope::Owner(SubscriberId::from_authorized_host_id("console".to_owned())),
            "pty-data-1",
            serde_json::json!("YWJj"),
        );

        let events = owner.drain_blocking();
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].delivery, "owner_stream");
    }

    #[test]
    fn broadcast_scope_reaches_every_subscriber() {
        let registry = SubscriberRegistry::new();
        let first = registry.register("a");
        let second = registry.register("b");
        let sink = DaemonEventSink::new(registry);

        sink.publish(
            EventScope::Everyone,
            "exec://orchestration-changed",
            serde_json::json!({}),
        );

        assert_eq!(first.drain_blocking()[0].delivery, "durable_state");
        assert_eq!(second.drain_blocking().len(), 1);
    }
}
