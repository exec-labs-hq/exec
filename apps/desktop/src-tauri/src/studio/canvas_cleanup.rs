//! The native-only `canvas_harness_cleanup` event (contracts 12.4.1 and 12.4.2).
//!
//! The daemon publishes it owner-scoped. Only the event pump consumes it, and it is never forwarded to
//! a webview. Exactly six keys; any other key, a wrong type or an unknown state is dropped.

use std::sync::Arc;

use serde::Deserialize;

use super::commands::apply_cleanup;
use super::state::StudioState;

pub(crate) const CANVAS_CLEANUP_EVENT: &str = "canvas_harness_cleanup";

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct CanvasHarnessCleanup {
    pub(crate) thread_id: String,
    pub(crate) project_id: String,
    pub(crate) run_id: String,
    pub(crate) session_id: String,
    pub(crate) account_epoch: u64,
    pub(crate) state: String,
}

impl CanvasHarnessCleanup {
    /// Strict decode of the exact payload. `None` for anything else.
    pub(crate) fn decode(payload: serde_json::Value) -> Option<Self> {
        let event: Self = serde_json::from_value(payload).ok()?;
        let bounded = |text: &str| !text.trim().is_empty() && text.len() <= 512;
        (matches!(event.state.as_str(), "pending" | "retired")
            && bounded(&event.thread_id)
            && bounded(&event.project_id)
            && bounded(&event.run_id)
            && bounded(&event.session_id)
            && event.account_epoch != 0
            && event.account_epoch <= 9_007_199_254_740_991)
            .then_some(event)
    }
}

impl StudioState {
    /// Called from the daemon event pump. Finds the retained project and applies the pure transition.
    /// No authority call: cleanup uses the binding's captured identity (G3).
    pub(crate) fn apply_canvas_cleanup(self: &Arc<Self>, event: CanvasHarnessCleanup) -> bool {
        let project = self
            .projects
            .lock()
            .ok()
            .and_then(|projects| projects.get(&event.project_id).cloned());
        project.is_some_and(|project| apply_cleanup(&project, &event))
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::{CanvasHarnessCleanup, CANVAS_CLEANUP_EVENT};

    fn payload() -> serde_json::Value {
        json!({"thread_id":"t","project_id":"cp_test","run_id":"r","session_id":"s",
            "account_epoch":1,"state":"pending"})
    }

    #[test]
    fn the_event_is_exactly_six_keys_with_a_known_state() {
        assert_eq!(CANVAS_CLEANUP_EVENT, "canvas_harness_cleanup");
        assert!(CanvasHarnessCleanup::decode(payload()).is_some());
        let mut retired = payload();
        retired["state"] = json!("retired");
        assert!(CanvasHarnessCleanup::decode(retired).is_some());
        for bad in [
            json!({"state":"exploded"}),
            json!({"extra":1}),
            json!({"account_epoch":0}),
            json!({"account_epoch":-1}),
            json!({"account_epoch":9_007_199_254_740_992_u64}),
            json!({"session_id":""}),
            json!({"run_id":7}),
        ] {
            let mut event = payload();
            for (key, value) in bad.as_object().unwrap() {
                event[key] = value.clone();
            }
            assert!(CanvasHarnessCleanup::decode(event).is_none(), "{bad}");
        }
        let mut seven = payload();
        seven["seq"] = json!(1);
        assert!(
            CanvasHarnessCleanup::decode(seven).is_none(),
            "a historical seventh key is refused"
        );
        let mut five = payload();
        five.as_object_mut().unwrap().remove("state");
        assert!(CanvasHarnessCleanup::decode(five).is_none());
    }
}
