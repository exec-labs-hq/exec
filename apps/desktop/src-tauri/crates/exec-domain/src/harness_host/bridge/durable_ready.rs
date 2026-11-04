//! A successful durable ready result belongs to one live Host epoch.
use super::*;

impl HarnessHostBridge {
    pub(crate) fn remember_durable_ready(&self, ready: &protocol::SessionReadyResult) {
        // The reader may still be unwinding waiter delivery; successful durable
        // binding is also sufficient to register this exact response generation.
        self.shared.observe_binding_generation(
            &ready.binding.session_id,
            ready.binding.binding_generation,
        );
        let generations = self.shared.binding_generations.lock().unwrap();
        if !self.is_terminal()
            && generations.get(&ready.binding.session_id) == Some(&ready.binding.binding_generation)
        {
            self.shared
                .durable_ready
                .lock()
                .unwrap()
                .insert(ready.binding.session_id.clone(), ready.clone());
        }
    }

    pub(crate) fn durable_ready(&self, session_id: &str) -> Option<protocol::SessionReadyResult> {
        let generations = self.shared.binding_generations.lock().unwrap();
        if self.is_terminal()
            || self
                .shared
                .quarantined_sessions
                .lock()
                .unwrap()
                .contains(session_id)
        {
            return None;
        }
        let mut ready = self
            .shared
            .durable_ready
            .lock()
            .unwrap()
            .get(session_id)?
            .clone();
        if generations.get(session_id) != Some(&ready.binding.binding_generation) {
            return None;
        }
        ready.reused = true;
        Some(ready)
    }
}
