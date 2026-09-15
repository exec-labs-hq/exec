//! One-terminal-response ownership for Lane B requests.
//!
//! The connection reader owns cancellation while workers own execution. This
//! small registry lets a cancellation win before or during dispatch without
//! ever emitting a second terminal response for the same request id.

use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::{Arc, Mutex};

const MAX_COMPLETED_IDS: usize = 256;

#[derive(Clone, Copy, Eq, PartialEq)]
enum State {
    Queued,
    Running,
}

struct Inner {
    active: HashMap<String, State>,
    completed: VecDeque<String>,
    completed_set: HashSet<String>,
}

/// Per-connection, bounded request ownership for Lane B.
pub(super) struct StreamRequests {
    inner: Mutex<Inner>,
}

impl StreamRequests {
    pub(super) fn new() -> Arc<Self> {
        Arc::new(Self {
            inner: Mutex::new(Inner {
                active: HashMap::new(),
                completed: VecDeque::new(),
                completed_set: HashSet::new(),
            }),
        })
    }

    /// Reserves a new request id. A duplicate id cannot replace its original
    /// waiter because that would make a terminal response ambiguous.
    pub(super) fn reserve(&self, request_id: &str) -> bool {
        let Ok(mut inner) = self.inner.lock() else {
            return false;
        };
        if inner.active.contains_key(request_id) || inner.completed_set.contains(request_id) {
            return false;
        }
        inner.active.insert(request_id.to_owned(), State::Queued);
        true
    }

    /// Starts an uncancelled queued request. A cancelled queued request was
    /// removed by the reader and must never reach the portable operation.
    pub(super) fn begin(&self, request_id: &str) -> bool {
        let Ok(mut inner) = self.inner.lock() else {
            return false;
        };
        let Some(state) = inner.active.get_mut(request_id) else {
            return false;
        };
        if *state != State::Queued {
            return false;
        }
        *state = State::Running;
        true
    }

    /// Claims the right to emit a normal terminal response after execution.
    /// A cancellation that won during work has already removed this id.
    pub(super) fn finish(&self, request_id: &str) -> bool {
        let Ok(mut inner) = self.inner.lock() else {
            return false;
        };
        if inner.active.remove(request_id).is_none() {
            return false;
        }
        remember(&mut inner, request_id);
        true
    }

    /// Claims the right to emit a cancelled terminal response. Returning false
    /// means the request already produced its one terminal response.
    pub(super) fn cancel(&self, request_id: &str) -> bool {
        let Ok(mut inner) = self.inner.lock() else {
            return false;
        };
        if inner.completed_set.contains(request_id) {
            return false;
        }
        inner.active.remove(request_id);
        remember(&mut inner, request_id);
        true
    }
}

fn remember(inner: &mut Inner, request_id: &str) {
    inner.completed.push_back(request_id.to_owned());
    inner.completed_set.insert(request_id.to_owned());
    if inner.completed.len() > MAX_COMPLETED_IDS {
        if let Some(expired) = inner.completed.pop_front() {
            inner.completed_set.remove(&expired);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::StreamRequests;

    #[test]
    fn cancellation_wins_before_or_during_execution_once() {
        let requests = StreamRequests::new();
        assert!(requests.reserve("queued"));
        assert!(requests.cancel("queued"));
        assert!(!requests.begin("queued"));
        assert!(!requests.cancel("queued"));

        assert!(requests.reserve("running"));
        assert!(requests.begin("running"));
        assert!(requests.cancel("running"));
        assert!(!requests.finish("running"));
    }
}
