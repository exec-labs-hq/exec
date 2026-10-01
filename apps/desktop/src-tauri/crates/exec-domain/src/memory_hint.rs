//! Fire-and-forget completion hints for the local memory curation service.

use std::sync::Arc;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CompletionHint {
    pub harness_id: String,
    pub native_session_id: Option<String>,
    pub project_id: Option<String>,
    pub at_ms: i64,
}

pub trait MemoryCompletionSink: Send + Sync {
    fn session_completed(&self, hint: CompletionHint);
}

#[derive(Default)]
pub struct NoopMemoryCompletionSink;

impl MemoryCompletionSink for NoopMemoryCompletionSink {
    fn session_completed(&self, _: CompletionHint) {}
}

pub fn noop_completion_sink() -> Arc<dyn MemoryCompletionSink> {
    Arc::new(NoopMemoryCompletionSink)
}
