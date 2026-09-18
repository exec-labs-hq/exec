//! Owner-scoped terminal events.

use super::*;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct PtyExitEvent {
    id: String,
    thread_id: String,
    reason: &'static str,
}

pub(crate) fn emit_exit(
    events: &dyn EventSink,
    owner: &SubscriberId,
    id: &str,
    thread_id: &str,
    reason: &'static str,
) {
    let event_name = format!("pty-exit-{id}");
    let scope = if owner.as_str() == "*" {
        EventScope::Everyone
    } else {
        EventScope::Owner(owner.clone())
    };
    crate::event_sink::emit(
        events,
        scope,
        &event_name,
        PtyExitEvent {
            id: id.to_string(),
            thread_id: thread_id.to_string(),
            reason,
        },
    );
}
