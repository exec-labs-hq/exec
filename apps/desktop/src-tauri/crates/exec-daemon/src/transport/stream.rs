//! One-terminal-response ownership for Lane B requests.
//!
//! The connection reader owns cancellation while workers own execution. This
//! small registry lets a cancellation win before or during dispatch without
//! ever emitting a second terminal response for the same request id.
//!
//! Each request also owns one cancellation flag. The worker receives it from `begin`, and a
//! cancellation, a client deadline or connection teardown sets it, so a Canvas start that is
//! already running observes the same signal the transport raised.

use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

const MAX_COMPLETED_IDS: usize = 256;

#[derive(Clone, Copy, Eq, PartialEq)]
enum State {
    Queued,
    Running,
}

struct Entry {
    state: State,
    cancelled: Arc<AtomicBool>,
}

struct Inner {
    active: HashMap<String, Entry>,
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
        inner.active.insert(
            request_id.to_owned(),
            Entry {
                state: State::Queued,
                cancelled: Arc::new(AtomicBool::new(false)),
            },
        );
        true
    }

    /// Starts an uncancelled queued request and returns ITS cancellation flag. A cancelled queued
    /// request was removed by the reader and must never reach the portable operation. The worker's
    /// received-at instant is `ConnectionJob.received_at`, so none is stored here.
    pub(super) fn begin(&self, request_id: &str) -> Option<Arc<AtomicBool>> {
        let Ok(mut inner) = self.inner.lock() else {
            return None;
        };
        let entry = inner.active.get_mut(request_id)?;
        if entry.state != State::Queued {
            return None;
        }
        entry.state = State::Running;
        Some(entry.cancelled.clone())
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
    /// means the request already produced its one terminal response. The flag is set before the
    /// entry is removed, so a running worker sees the cancellation.
    pub(super) fn cancel(&self, request_id: &str) -> bool {
        let Ok(mut inner) = self.inner.lock() else {
            return false;
        };
        if inner.completed_set.contains(request_id) {
            return false;
        }
        if let Some(entry) = inner.active.remove(request_id) {
            entry.cancelled.store(true, Ordering::SeqCst);
        }
        remember(&mut inner, request_id);
        true
    }

    /// Connection teardown: every RUNNING request's flag is set, and every QUEUED request is
    /// dropped (so `begin` returns `None` for it).
    pub(super) fn cancel_all(&self) {
        let Ok(mut inner) = self.inner.lock() else {
            return;
        };
        inner.active.retain(|_, entry| {
            entry.cancelled.store(true, Ordering::SeqCst);
            entry.state == State::Running
        });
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
    use std::sync::atomic::Ordering;

    #[test]
    fn cancellation_wins_before_or_during_execution_once() {
        let requests = StreamRequests::new();
        assert!(requests.reserve("queued"));
        assert!(requests.cancel("queued"));
        assert!(requests.begin("queued").is_none());
        assert!(!requests.cancel("queued"));

        assert!(requests.reserve("running"));
        let flag = requests.begin("running").expect("a queued request begins");
        assert!(!flag.load(Ordering::SeqCst));
        assert!(requests.cancel("running"));
        assert!(
            flag.load(Ordering::SeqCst),
            "the running worker's flag is set"
        );
        assert!(!requests.finish("running"));
    }

    #[test]
    fn begin_returns_the_flag_once_and_a_second_begin_is_refused() {
        let requests = StreamRequests::new();
        assert!(requests.reserve("one"));
        assert!(requests.begin("one").is_some());
        assert!(requests.begin("one").is_none());
        assert!(requests.begin("unknown").is_none());
    }

    #[test]
    fn teardown_sets_running_flags_and_drops_queued_requests() {
        let requests = StreamRequests::new();
        assert!(requests.reserve("running"));
        assert!(requests.reserve("queued"));
        let flag = requests.begin("running").unwrap();
        requests.cancel_all();
        assert!(flag.load(Ordering::SeqCst));
        assert!(
            requests.begin("queued").is_none(),
            "a queued request never starts"
        );
        assert!(
            requests.finish("running"),
            "a running request still owns its one terminal response"
        );
    }
}
