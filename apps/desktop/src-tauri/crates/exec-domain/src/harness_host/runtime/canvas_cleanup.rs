//! Canvas slot reclamation and the native-only cleanup events (contracts 12.4.1 and 12.4.2).
//!
//! A slot is removed only after correlated session closure, both physical stop facts of its captured
//! epoch, or proof that no session create was ever enqueued. Anything else keeps it `Closing`.

use super::super::bridge::StopProof;
use super::canvas_admission::flip_canvas_closing;
use super::canvas_binding::{never_enqueued, CanvasBinding, CleanupLedger};
use super::*;
use crate::SubscriberId;

pub(crate) const CANVAS_CLEANUP_EVENT: &str = "canvas_harness_cleanup";

/// The identity a cleanup event and a reclaim need, copied out of a slot.
#[derive(Clone)]
pub(crate) struct CanvasSlotFacts {
    pub(crate) session_id: String,
    pub(crate) subscriber: SubscriberId,
    pub(crate) thread_id: String,
    pub(crate) project_id: String,
    pub(crate) run_id: String,
    pub(crate) account_epoch: u64,
    pub(crate) cleanup: Arc<CleanupLedger>,
}

impl CanvasSlotFacts {
    pub(crate) fn of(session_id: &str, binding: &CanvasBinding) -> Self {
        Self {
            session_id: session_id.to_owned(),
            subscriber: binding.subscriber.clone(),
            thread_id: binding.thread_id.clone(),
            project_id: binding.project_id.clone(),
            run_id: binding.run_id.clone(),
            account_epoch: binding.account_epoch,
            cleanup: binding.cleanup.clone(),
        }
    }
}

#[derive(Serialize)]
struct CleanupPayload<'a> {
    thread_id: &'a str,
    project_id: &'a str,
    run_id: &'a str,
    session_id: &'a str,
    account_epoch: u64,
    state: &'static str,
}

impl HarnessHostRuntime {
    fn publish_canvas_cleanup(&self, facts: &CanvasSlotFacts, state: &'static str) {
        crate::event_sink::emit(
            self.events.as_ref(),
            EventScope::Owner(facts.subscriber.clone()),
            CANVAS_CLEANUP_EVENT,
            CleanupPayload {
                thread_id: &facts.thread_id,
                project_id: &facts.project_id,
                run_id: &facts.run_id,
                session_id: &facts.session_id,
                account_epoch: facts.account_epoch,
                state,
            },
        );
    }

    /// At most one `pending` per slot.
    pub(crate) fn publish_canvas_pending(&self, facts: &CanvasSlotFacts) {
        if facts.cleanup.first_pending() {
            self.publish_canvas_cleanup(facts, "pending");
        }
    }

    /// At most one `retired` per slot, and only after the removal that confirmed it.
    pub(crate) fn publish_canvas_retired(&self, facts: &CanvasSlotFacts) {
        if facts.cleanup.first_retired() {
            self.publish_canvas_cleanup(facts, "retired");
        }
    }

    /// Remove the slot only if it is still the one whose ledger was claimed. The caller proved closure.
    pub(crate) fn reclaim_canvas_slot(
        &self,
        session_id: &str,
        claimed: &Arc<CleanupLedger>,
    ) -> Option<CanvasSlotFacts> {
        let mut sessions = self.scoped_sessions.lock().ok()?;
        let facts = {
            let binding = sessions.get(session_id)?.canvas.as_ref()?;
            if !Arc::ptr_eq(&binding.cleanup, claimed) {
                return None;
            }
            CanvasSlotFacts::of(session_id, binding)
        };
        sessions.remove(session_id);
        Some(facts)
    }

    /// Remove the slot only under `never_enqueued`, evaluated under the slot lock on the same slot.
    pub(crate) fn remove_never_enqueued(
        &self,
        session_id: &str,
        claimed: &Arc<CleanupLedger>,
    ) -> Option<CanvasSlotFacts> {
        let mut sessions = self.scoped_sessions.lock().ok()?;
        let facts = {
            let binding = sessions.get(session_id)?.canvas.as_ref()?;
            if !never_enqueued(binding, claimed) {
                return None;
            }
            CanvasSlotFacts::of(session_id, binding)
        };
        sessions.remove(session_id);
        Some(facts)
    }

    /// Replaces both `sessions.clear()` sites. Non-Canvas slots are cleared exactly as before. Every
    /// Canvas slot is flipped to `Closing` (its control cancelled first), then partitioned: CONFIRMED
    /// (never enqueued, or both stop facts) slots are removed; every other Canvas slot stays.
    /// Revocation and events run after the slot lock is released.
    pub(crate) fn clear_scoped_sessions(&self) {
        let mut confirmed = Vec::new();
        let mut unresolved = Vec::new();
        {
            let Ok(mut sessions) = self.scoped_sessions.lock() else {
                return;
            };
            let ids: Vec<String> = sessions.keys().cloned().collect();
            for id in ids {
                let Some(owner) = sessions.get_mut(&id) else {
                    continue;
                };
                if owner.kind != ScopedSessionKind::Canvas || owner.canvas.is_none() {
                    sessions.remove(&id);
                    continue;
                }
                let _ = flip_canvas_closing(owner, &id);
                let Some(binding) = owner.canvas.as_ref() else {
                    continue;
                };
                let facts = CanvasSlotFacts::of(&id, binding);
                let stopped = binding
                    .stop
                    .as_ref()
                    .is_some_and(|stop| stop.proof() == StopProof::Acknowledged);
                if stopped || never_enqueued(binding, &binding.cleanup) {
                    sessions.remove(&id);
                    confirmed.push(facts);
                } else {
                    unresolved.push(facts);
                }
            }
        }
        for facts in confirmed.iter().chain(unresolved.iter()) {
            self.canvas_mcp.revoke_session(&facts.session_id);
        }
        for facts in &confirmed {
            self.publish_canvas_retired(facts);
        }
        for facts in &unresolved {
            self.publish_canvas_pending(facts);
        }
    }
}
