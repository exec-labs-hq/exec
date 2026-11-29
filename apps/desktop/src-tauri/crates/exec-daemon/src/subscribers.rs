//! Bounded, owner-scoped event queues, one per connected subscriber.
//!
//! Delivery is advisory: a slow or dead subscriber must never block a domain
//! operation or grow memory without bound. Each queue therefore drops its
//! oldest events under pressure and records a monotonic cursor so a
//! reconnecting client can detect the gap and resynchronise.

use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Condvar, Mutex};

/// The largest number of pending events a single subscriber may hold before
/// the daemon drops its oldest event. This bounds memory per connection.
const MAX_PENDING_EVENTS: usize = 2048;

#[derive(Clone, Debug)]
pub(crate) struct EventOwner {
    pub(crate) user_id: Arc<str>,
    pub(crate) session_epoch: u64,
}

#[derive(Clone, Debug)]
pub struct QueuedEvent {
    pub name: String,
    pub payload: serde_json::Value,
    pub cursor: u64,
    pub delivery: &'static str,
    pub(crate) owner: Option<EventOwner>,
}

struct QueueState {
    pending: VecDeque<QueuedEvent>,
    next_cursor: u64,
    dropped: u64,
    closed: bool,
}

/// A single subscriber's bounded event queue.
pub struct Subscriber {
    state: Mutex<QueueState>,
    ready: Condvar,
}

impl Subscriber {
    fn new() -> Self {
        Self {
            state: Mutex::new(QueueState {
                pending: VecDeque::new(),
                next_cursor: 1,
                dropped: 0,
                closed: false,
            }),
            ready: Condvar::new(),
        }
    }

    fn enqueue(
        &self,
        name: String,
        payload: serde_json::Value,
        delivery: &'static str,
        owner: Option<EventOwner>,
    ) {
        let mut state = match self.state.lock() {
            Ok(state) => state,
            Err(_) => return,
        };
        if state.closed {
            return;
        }
        let cursor = state.next_cursor;
        state.next_cursor += 1;
        if state.pending.len() >= MAX_PENDING_EVENTS {
            state.pending.pop_front();
            state.dropped += 1;
        }
        state.pending.push_back(QueuedEvent {
            name,
            payload,
            cursor,
            delivery,
            owner,
        });
        drop(state);
        self.ready.notify_one();
    }

    /// Blocks until at least one event is pending or the queue is closed, then
    /// drains everything currently queued. An empty vec means the queue closed.
    pub fn drain_blocking(&self) -> Vec<QueuedEvent> {
        let mut state = match self.state.lock() {
            Ok(state) => state,
            Err(_) => return Vec::new(),
        };
        loop {
            if !state.pending.is_empty() {
                return state.pending.drain(..).collect();
            }
            if state.closed {
                return Vec::new();
            }
            state = match self.ready.wait(state) {
                Ok(state) => state,
                Err(_) => return Vec::new(),
            };
        }
    }

    pub fn close(&self) {
        if let Ok(mut state) = self.state.lock() {
            state.closed = true;
        }
        self.ready.notify_all();
    }

    pub fn dropped_count(&self) -> u64 {
        self.state.lock().map(|state| state.dropped).unwrap_or(0)
    }
}

/// The set of live subscribers, keyed by their authorized identity.
#[derive(Default)]
pub struct SubscriberRegistry {
    subscribers: Mutex<HashMap<String, Arc<Subscriber>>>,
}

impl SubscriberRegistry {
    pub fn new() -> Arc<Self> {
        Arc::new(Self::default())
    }

    /// Registers a subscriber under an already-authorized identity. A repeated
    /// identity replaces the prior queue, closing it so its writer exits.
    pub fn register(&self, id: &str) -> Arc<Subscriber> {
        let subscriber = Arc::new(Subscriber::new());
        if let Ok(mut map) = self.subscribers.lock() {
            if let Some(previous) = map.insert(id.to_owned(), subscriber.clone()) {
                previous.close();
            }
        }
        subscriber
    }

    pub fn unregister(&self, id: &str) {
        if let Ok(mut map) = self.subscribers.lock() {
            if let Some(subscriber) = map.remove(id) {
                subscriber.close();
            }
        }
    }

    /// Removes a registration only when this connection still owns it.
    ///
    /// A reconnect may replace a bearer-bound remote owner while the old
    /// connection is still unwinding. Pointer identity prevents that old
    /// cleanup from closing the replacement subscriber.
    pub fn unregister_if_same(&self, id: &str, expected: &Arc<Subscriber>) {
        if let Ok(mut map) = self.subscribers.lock() {
            if map
                .get(id)
                .is_some_and(|current| Arc::ptr_eq(current, expected))
            {
                if let Some(subscriber) = map.remove(id) {
                    subscriber.close();
                }
            }
        }
    }

    /// Enqueues an event to exactly one authorized owner. Unknown owners are a
    /// no-op: a disconnected owner must not fail the producing operation.
    pub fn enqueue_owner(
        &self,
        id: &str,
        name: &str,
        payload: serde_json::Value,
        delivery: &'static str,
    ) {
        if let Ok(map) = self.subscribers.lock() {
            if let Some(subscriber) = map.get(id) {
                subscriber.enqueue(name.to_owned(), payload, delivery, None);
            }
        }
    }

    pub(crate) fn enqueue_account_owner(
        &self,
        id: &str,
        name: &str,
        payload: serde_json::Value,
        owner: EventOwner,
    ) {
        if let Ok(map) = self.subscribers.lock() {
            if let Some(subscriber) = map.get(id) {
                subscriber.enqueue(name.to_owned(), payload, "owner_stream", Some(owner));
            }
        }
    }

    /// Enqueues a broadcast event to every current subscriber.
    pub fn enqueue_broadcast(
        &self,
        name: &str,
        payload: &serde_json::Value,
        delivery: &'static str,
    ) {
        if let Ok(map) = self.subscribers.lock() {
            for subscriber in map.values() {
                subscriber.enqueue(name.to_owned(), payload.clone(), delivery, None);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn owner_events_reach_only_the_authorized_subscriber() {
        let registry = SubscriberRegistry::new();
        let owner = registry.register("owner");
        let other = registry.register("other");

        registry.enqueue_owner(
            "owner",
            "pty-data-1",
            serde_json::json!("YWJj"),
            "owner_stream",
        );

        let owner_events = owner.drain_blocking();
        assert_eq!(owner_events.len(), 1);
        assert_eq!(owner_events[0].name, "pty-data-1");

        other.close();
        assert!(other.drain_blocking().is_empty());
    }

    #[test]
    fn a_slow_subscriber_drops_its_oldest_events_under_pressure() {
        let registry = SubscriberRegistry::new();
        let subscriber = registry.register("owner");
        for index in 0..(MAX_PENDING_EVENTS + 10) {
            registry.enqueue_owner(
                "owner",
                "pty-data-1",
                serde_json::json!(index),
                "owner_stream",
            );
        }
        assert_eq!(subscriber.dropped_count(), 10);
        let drained = subscriber.drain_blocking();
        assert_eq!(drained.len(), MAX_PENDING_EVENTS);
        // The oldest ten were dropped, so the first surviving cursor is 11.
        assert_eq!(drained[0].cursor, 11);
    }

    #[test]
    fn stale_cleanup_cannot_unregister_a_reconnected_owner() {
        let registry = SubscriberRegistry::new();
        let first = registry.register("owner");
        let replacement = registry.register("owner");

        registry.unregister_if_same("owner", &first);
        registry.enqueue_owner(
            "owner",
            "pty-data-1",
            serde_json::json!("YWJj"),
            "owner_stream",
        );

        assert_eq!(replacement.drain_blocking().len(), 1);
    }
}
