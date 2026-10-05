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

/// The event the Kanban board listens for. Like every board event it is an
/// identifier-only invalidation: the renderer re-reads its narrow snapshot, so a
/// lost event costs a little staleness and never a wrong card.
pub const LOOP_RUN_CHANGED: &str = "exec://loop-run-changed";

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct LoopRunChanged {
    run_id: String,
}

/// Nudge the board to refetch the goal that owns this run. Shared by the
/// scheduler and by terminal-agent admission so both paths speak one event.
pub fn notify_loop_run_changed(events: &dyn crate::event_sink::EventSink, run_id: &str) {
    crate::event_sink::emit(
        events,
        crate::event_sink::EventScope::Everyone,
        LOOP_RUN_CHANGED,
        LoopRunChanged {
            run_id: run_id.to_owned(),
        },
    );
}
