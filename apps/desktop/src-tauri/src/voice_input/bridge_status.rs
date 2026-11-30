//! Read-only voice state for the Console and menu bar.

use super::VoiceInputBridge;

impl VoiceInputBridge {
    pub fn voice_muted(&self) -> bool {
        self.shared.inner.lock().unwrap().muted
    }

    pub(crate) fn has_voice_destination(&self) -> bool {
        let inner = self.shared.inner.lock().unwrap();
        inner.bound_conversation_id.is_some() || inner.spoken_replies
    }

    pub(crate) fn voice_call_id(&self) -> Option<String> {
        self.shared.inner.lock().unwrap().call_id.clone()
    }

    pub(crate) fn voice_is_snoozed(&self) -> bool {
        self.shared.inner.lock().unwrap().is_snoozed()
    }

    pub fn spoken_replies(&self) -> bool {
        self.shared.inner.lock().unwrap().spoken_replies
    }

    pub(crate) fn handsfree_active(&self) -> bool {
        self.shared.state_tx.borrow().mode == Some(crate::state::Mode::HandsFree)
    }

    pub fn has_live_call(&self) -> bool {
        let state = self.shared.state_tx.borrow().state;
        self.shared.inner.lock().unwrap().has_live_call(state)
    }
}
