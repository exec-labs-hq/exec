//! Bounded forwarding of session-completion hints into memoryd.

use std::collections::VecDeque;
use std::sync::{Arc, Mutex};

use exec_domain::memory_hint::{CompletionHint, MemoryCompletionSink};
use exec_memory_protocol::MemoryOp;
use tokio::sync::Notify;

use super::client::MemoryManager;

const CAPACITY: usize = 256;

pub struct MemoryCompletionHints {
    queue: Mutex<VecDeque<CompletionHint>>,
    notify: Notify,
}

impl MemoryCompletionHints {
    pub fn start(manager: MemoryManager) -> Arc<Self> {
        let sink = Arc::new(Self {
            queue: Mutex::new(VecDeque::with_capacity(CAPACITY)),
            notify: Notify::new(),
        });
        let forwarder = sink.clone();
        tokio::spawn(async move { forwarder.forward(manager).await });
        sink
    }

    async fn forward(self: Arc<Self>, manager: MemoryManager) {
        loop {
            let hint = self.pop();
            let Some(hint) = hint else {
                self.notify.notified().await;
                continue;
            };
            let _ = manager
                .query(MemoryOp::MarkCompleted {
                    harness_id: hint.harness_id,
                    native_session_id: hint.native_session_id,
                    project_id: hint.project_id,
                    at_ms: hint.at_ms,
                })
                .await;
        }
    }

    fn pop(&self) -> Option<CompletionHint> {
        self.queue
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .pop_front()
    }
}

impl MemoryCompletionSink for MemoryCompletionHints {
    fn session_completed(&self, hint: CompletionHint) {
        let mut queue = self.queue.lock().unwrap_or_else(|error| error.into_inner());
        if queue.len() == CAPACITY {
            queue.pop_front();
        }
        queue.push_back(hint);
        drop(queue);
        self.notify.notify_one();
    }
}
