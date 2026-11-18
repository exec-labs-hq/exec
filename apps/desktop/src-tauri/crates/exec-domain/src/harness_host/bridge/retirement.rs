//! Proof that a Host epoch owns no work, so an idle retirement cannot strand any of it.

use super::*;

impl HarnessHostBridge {
    /// True only when this epoch holds no in-flight request, no attached or quarantined session
    /// binding, no active turn and no admitted content callback. A terminal epoch or any poisoned
    /// lock answers false: retirement acts on proof, never on the absence of evidence.
    pub fn is_unleased(&self) -> bool {
        let shared = &self.shared;
        !self.is_terminal()
            && shared
                .pending
                .lock()
                .is_ok_and(|pending| pending.is_empty())
            && shared
                .binding_generations
                .lock()
                .is_ok_and(|bindings| bindings.is_empty())
            && shared
                .quarantined_sessions
                .lock()
                .is_ok_and(|sessions| sessions.is_empty())
            && shared
                .active_turns
                .lock()
                .is_ok_and(|turns| turns.is_empty())
            && shared.content_worker.is_idle()
    }
}

#[cfg(test)]
impl HarnessHostBridge {
    /// Marks a turn active, as the Host's own turn-start event does.
    pub(crate) fn start_turn_for_test(&self, session_id: &str) {
        self.shared
            .active_turns
            .lock()
            .unwrap()
            .insert(session_id.into(), "turn".into());
    }

    /// Holds `wait_for_disconnect` open until `release_disconnect_for_test` runs.
    pub(crate) fn hold_disconnect_for_test(&self) {
        *self.shared.reader_finished.0.lock().unwrap() = false;
    }

    /// Releases a held `wait_for_disconnect`.
    pub(crate) fn release_disconnect_for_test(&self) {
        *self.shared.reader_finished.0.lock().unwrap() = true;
        self.shared.reader_finished.1.notify_all();
    }
}

#[cfg(test)]
#[path = "retirement_tests.rs"]
mod tests;
