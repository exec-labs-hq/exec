//! Bounded forwarding of session-completion hints into memoryd.

use std::collections::VecDeque;
use std::sync::{Arc, Mutex};

use exec_domain::memory_hint::{CompletionHint, MemoryCompletionSink};
use exec_memory_protocol::MemoryOp;
use tokio::sync::Notify;

use super::client::MemoryManager;
use super::oss_gate::OssMemoryGate;

const CAPACITY: usize = 256;

pub struct MemoryCompletionHints {
    queue: Mutex<VecDeque<CompletionHint>>,
    notify: Notify,
    gate: Arc<OssMemoryGate>,
}

impl MemoryCompletionHints {
    pub fn start(manager: MemoryManager) -> Arc<Self> {
        Self::start_gated(manager, OssMemoryGate::enabled_always())
    }

    pub fn start_gated(manager: MemoryManager, gate: Arc<OssMemoryGate>) -> Arc<Self> {
        let sink = Arc::new(Self {
            queue: Mutex::new(VecDeque::with_capacity(CAPACITY)),
            notify: Notify::new(),
            gate,
        });
        let forwarder = sink.clone();
        tokio::spawn(async move { forwarder.forward(manager).await });
        sink
    }

    async fn forward(self: Arc<Self>, manager: MemoryManager) {
        loop {
            self.gate.wait_until_enabled().await;
            let hint = self.pop();
            let Some(hint) = hint else {
                self.notify.notified().await;
                continue;
            };
            if !self.gate.is_enabled() {
                continue;
            }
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
        if !self.gate.is_enabled() {
            return;
        }
        let mut queue = self.queue.lock().unwrap_or_else(|error| error.into_inner());
        if queue.len() == CAPACITY {
            queue.pop_front();
        }
        queue.push_back(hint);
        drop(queue);
        self.notify.notify_one();
    }
}

#[cfg(test)]
mod tests {
    use std::time::{Duration, Instant};

    use exec_mcp_hub::{Principal, Provider, ToolCall};
    use exec_mcp_protocol::tool::ErrorCode;
    use serde_json::json;

    use super::*;
    use crate::memory::MemoryProvider;

    #[tokio::test]
    async fn disabled_oss_gate_drops_completion_hints_without_enqueuing() {
        let temp = tempfile::tempdir().unwrap();
        let gate = OssMemoryGate::new(true, false);
        let sink = MemoryCompletionHints::start_gated(MemoryManager::new(temp.path()), gate);
        sink.session_completed(CompletionHint {
            harness_id: "codex".into(),
            native_session_id: Some("session-1".into()),
            project_id: None,
            at_ms: 42,
        });
        assert!(sink.pop().is_none());
    }

    #[tokio::test]
    async fn disabled_oss_gate_refuses_mcp_memory_tools_without_calling_memoryd() {
        let temp = tempfile::tempdir().unwrap();
        let gate = OssMemoryGate::new(true, false);
        let provider = MemoryProvider::new_gated(
            MemoryManager::new(temp.path()),
            tokio::runtime::Handle::current(),
            None,
            gate,
        );
        for tool in ["memory_overview", "memory_retrieve", "memory_remember"] {
            let err = provider
                .call(ToolCall {
                    call_id: "oss-disabled-probe".into(),
                    session: "session-1".into(),
                    tool: tool.into(),
                    principal: Principal::LocalUser,
                    arguments: json!({}),
                    deadline: Instant::now() + Duration::from_secs(1),
                })
                .unwrap_err();
            assert_eq!(err.code, ErrorCode::NotAllowed, "{tool}");
            assert_eq!(
                err.message,
                "Memory is not configured. Add an OpenRouter API key in Settings > General."
            );
        }
        assert!(!temp.path().join("memory.sock").exists());
    }
}
