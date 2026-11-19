//! Runtime-only child-task liveness owned by the native Harness Host.

use super::*;
use crate::harness_host::protocol::HarnessRuntimeEventPayloadTaskStatus;

#[derive(Default)]
pub(crate) struct BackgroundLiveness {
    tasks: Mutex<HashMap<BackgroundLivenessKey, std::collections::HashSet<String>>>,
}

#[derive(Clone, Eq, Hash, PartialEq)]
struct BackgroundLivenessKey {
    user_id: String,
    conversation_id: String,
}

impl BackgroundLiveness {
    /// Called only after the matching task transition committed to the ledger.
    pub(crate) fn record_committed_task(
        &self,
        user_id: &str,
        conversation_id: &str,
        task_id: &str,
        status: HarnessRuntimeEventPayloadTaskStatus,
    ) {
        let key = BackgroundLivenessKey {
            user_id: user_id.to_owned(),
            conversation_id: conversation_id.to_owned(),
        };
        let Ok(mut tasks) = self.tasks.lock() else {
            return;
        };
        if !matches!(
            status,
            HarnessRuntimeEventPayloadTaskStatus::Working
                | HarnessRuntimeEventPayloadTaskStatus::Waiting
        ) {
            if let Some(task_ids) = tasks.get_mut(&key) {
                task_ids.remove(task_id);
                if task_ids.is_empty() {
                    tasks.remove(&key);
                }
            }
            return;
        }
        tasks.entry(key).or_default().insert(task_id.to_owned());
    }

    pub(crate) fn contains(&self, user_id: &str, conversation_id: &str) -> bool {
        let key = BackgroundLivenessKey {
            user_id: user_id.to_owned(),
            conversation_id: conversation_id.to_owned(),
        };
        self.tasks
            .lock()
            .map(|tasks| tasks.contains_key(&key))
            // A poisoned liveness registry cannot prove there is no child
            // work. Keep the parent session attached until this Host epoch
            // ends instead of closing a possibly live sub-agent.
            .unwrap_or(true)
    }

    /// No committed `Working`/`Waiting` child task exists for any user. Poison counts as busy.
    pub(crate) fn is_empty(&self) -> bool {
        self.tasks.lock().is_ok_and(|tasks| tasks.is_empty())
    }

    pub(crate) fn clear(&self) {
        if let Ok(mut tasks) = self.tasks.lock() {
            tasks.clear();
        }
    }
}

impl HarnessHostRuntime {
    /// True only for child work belonging to this authenticated user's conversation.
    pub fn has_background_liveness(&self, user_id: &str, conversation_id: &str) -> bool {
        self.background_liveness.contains(user_id, conversation_id)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn liveness_is_owned_and_clears_when_the_child_becomes_idle() {
        let liveness = BackgroundLiveness::default();
        liveness.record_committed_task(
            "user-a",
            "conversation-a",
            "child-a",
            HarnessRuntimeEventPayloadTaskStatus::Working,
        );

        assert!(liveness.contains("user-a", "conversation-a"));
        assert!(!liveness.contains("user-b", "conversation-a"));

        liveness.record_committed_task(
            "user-a",
            "conversation-a",
            "child-a",
            HarnessRuntimeEventPayloadTaskStatus::Idle,
        );

        assert!(!liveness.contains("user-a", "conversation-a"));
    }
}
