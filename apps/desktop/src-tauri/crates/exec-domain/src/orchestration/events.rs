/// The one event the renderer listens for. It carries only the affected thread;
/// the renderer re-fetches its narrow snapshot rather than trusting a payload,
/// so a lost event costs a few seconds of staleness and never a wrong screen.
pub const ORCHESTRATION_CHANGED: &str = "exec://orchestration-changed";

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OrchestrationChanged {
    pub thread_id: String,
}

/// Portable counterpart for execution code that must not know its host's
/// windowing API. The renderer still receives the exact same event and payload.
pub fn notify_changed_with_sink(events: &dyn crate::event_sink::EventSink, thread_id: &str) {
    crate::event_sink::emit(
        events,
        crate::event_sink::EventScope::Everyone,
        ORCHESTRATION_CHANGED,
        OrchestrationChanged {
            thread_id: thread_id.to_owned(),
        },
    );
}
