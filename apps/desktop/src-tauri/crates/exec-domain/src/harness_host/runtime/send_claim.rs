//! One request at a time per conversation.
//!
//! The coding agent runs a single turn per conversation and refuses a second. Saving that second request
//! first and letting the agent refuse it left a failed turn with "output missing" under the working one,
//! and dropped the working turn from the Host's own record. So a send claims its conversation before
//! anything is written, and is refused here, with nothing saved, when the conversation is already busy.

use super::*;

/// Holds one conversation's send slot. Dropping it, on success or failure, frees the slot.
pub(crate) struct SendClaim {
    runtime: Arc<HarnessHostRuntime>,
    conversation_id: String,
}

impl Drop for SendClaim {
    fn drop(&mut self) {
        // A poisoned lock still holds a valid set, and a claim that stays forever would wedge the chat.
        self.runtime
            .sends_in_flight
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .remove(&self.conversation_id);
    }
}

impl HarnessHostRuntime {
    /// Claim the conversation for one send, or say it is busy.
    ///
    /// Two things make a conversation busy: another send of it is still being delivered (the claim set,
    /// which closes the window two simultaneous requests would otherwise slip through), and a turn that
    /// the Host is running now AND the ledger still shows open. Both are needed. The ledger alone is wrong
    /// after a restart, when a turn is left open with nothing running it, and refusing on that would lock
    /// the conversation forever. The Host alone is wrong for an instant at the end of a turn, because it
    /// forgets a turn just after the ledger commits its end, and a send landing then is not busy.
    pub(crate) async fn claim_send(
        self: &Arc<Self>,
        user_id: &str,
        conversation_id: &str,
    ) -> Result<SendClaim, ServiceError> {
        let inserted = self
            .sends_in_flight
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .insert(conversation_id.to_owned());
        if !inserted {
            return Err(busy());
        }
        // From here the claim is held, so an early return frees the slot.
        let claim = SendClaim {
            runtime: self.clone(),
            conversation_id: conversation_id.to_owned(),
        };
        if self.has_active_turn(user_id, conversation_id) {
            let (store, conversation) = (self.store.clone(), conversation_id.to_owned());
            let open = run_ledger(move || store.latest_open_turn_id(&conversation)).await?;
            if open.is_some() {
                return Err(busy());
            }
        }
        Ok(claim)
    }

    /// Whether this user's Host is running a turn for the conversation right now.
    pub fn has_active_turn(&self, user_id: &str, conversation_id: &str) -> bool {
        self.conversations_with_active_turn(user_id)
            .iter()
            .any(|running| running == conversation_id)
    }

    /// Every conversation this user's Host is running a turn for right now. Empty while no Host runs:
    /// nothing is being worked on then, which is also what an honest status has to say.
    pub fn conversations_with_active_turn(&self, user_id: &str) -> Vec<String> {
        self.state
            .lock()
            .map(|state| match &*state {
                RuntimeState::Running {
                    user_id: running_user_id,
                    bridge,
                } if running_user_id == user_id => bridge.active_turn_session_ids(),
                _ => Vec::new(),
            })
            .unwrap_or_default()
    }
}

fn busy() -> ServiceError {
    ServiceError::new(
        "conversation_busy",
        "This coding conversation is already working.",
        false,
    )
}
