//! In-flight unary correlation table.
//!
//! One connection multiplexes many unary calls and a stream of events over the
//! same pipe. Each call registers a slot under its correlation id; the single
//! reader thread settles that slot when the matching response arrives. A closed
//! connection drops every slot, which wakes each waiter with a disconnect.

use std::collections::HashMap;
use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::Mutex;

use exec_protocol::TerminalError;
use exec_protocol::UnaryResponse;

pub(crate) type StreamReply = Result<serde_json::Value, TerminalError>;

/// Maps correlation ids to the caller waiting on each response.
#[derive(Default)]
pub(crate) struct PendingRegistry {
    slots: Mutex<HashMap<String, Sender<UnaryResponse>>>,
}

impl PendingRegistry {
    /// Reserves a slot for `id` and returns the receiver the caller blocks on.
    pub(crate) fn register(&self, id: String) -> Receiver<UnaryResponse> {
        let (tx, rx) = channel();
        if let Ok(mut slots) = self.slots.lock() {
            slots.insert(id, tx);
        }
        rx
    }

    /// Delivers a response to its waiter, if one is still listening.
    pub(crate) fn settle(&self, id: &str, response: UnaryResponse) {
        if let Ok(mut slots) = self.slots.lock() {
            if let Some(tx) = slots.remove(id) {
                let _ = tx.send(response);
            }
        }
    }

    /// Abandons a slot whose caller stopped waiting (timeout or cancel).
    pub(crate) fn abandon(&self, id: &str) {
        if let Ok(mut slots) = self.slots.lock() {
            slots.remove(id);
        }
    }

    /// Drops every slot. Dropping the senders wakes each waiter with a
    /// disconnect error, which the caller reports as a lost connection.
    pub(crate) fn clear(&self) {
        if let Ok(mut slots) = self.slots.lock() {
            slots.clear();
        }
    }
}

/// Correlates the one terminal result of each Lane B operation.
#[derive(Default)]
pub(crate) struct StreamPendingRegistry {
    slots: Mutex<HashMap<String, Sender<StreamReply>>>,
}

/// Confirms that the daemon attached an event subscription before its caller
/// publishes or depends on owner-scoped events. Without this acknowledgement,
/// a fast publisher can race the server's subscription frame processing.
#[derive(Default)]
pub(crate) struct SubscriptionRegistry {
    slots: Mutex<HashMap<String, Sender<()>>>,
}

impl SubscriptionRegistry {
    pub(crate) fn register(&self, id: String) -> Receiver<()> {
        let (tx, rx) = channel();
        if let Ok(mut slots) = self.slots.lock() {
            slots.insert(id, tx);
        }
        rx
    }

    pub(crate) fn settle(&self, id: &str) {
        if let Ok(mut slots) = self.slots.lock() {
            if let Some(tx) = slots.remove(id) {
                let _ = tx.send(());
            }
        }
    }

    pub(crate) fn abandon(&self, id: &str) {
        if let Ok(mut slots) = self.slots.lock() {
            slots.remove(id);
        }
    }

    pub(crate) fn clear(&self) {
        if let Ok(mut slots) = self.slots.lock() {
            slots.clear();
        }
    }
}

impl StreamPendingRegistry {
    pub(crate) fn register(&self, id: String) -> Receiver<StreamReply> {
        let (tx, rx) = channel();
        if let Ok(mut slots) = self.slots.lock() {
            slots.insert(id, tx);
        }
        rx
    }

    pub(crate) fn settle(&self, id: &str, response: StreamReply) {
        if let Ok(mut slots) = self.slots.lock() {
            if let Some(tx) = slots.remove(id) {
                let _ = tx.send(response);
            }
        }
    }

    pub(crate) fn abandon(&self, id: &str) {
        if let Ok(mut slots) = self.slots.lock() {
            slots.remove(id);
        }
    }

    pub(crate) fn clear(&self) {
        if let Ok(mut slots) = self.slots.lock() {
            slots.clear();
        }
    }
}
