//! Advisory sandbox transcript events scoped to authenticated user connections.

use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::Arc;

use exec_domain::harness_host::protocol::{
    ActivityEvent, ActivityEventStatus, HarnessEvent, HarnessEventEnvelope, MessageDeltaEvent,
    TurnEvent, TurnEventStatus,
};
use exec_domain::harness_host::runtime::HARNESS_EVENT;
use exec_domain::store::ledger::TurnTerminalState;

use crate::capabilities::SessionAuthority;
use crate::subscribers::{EventOwner, SubscriberRegistry};

use super::ledger::TurnLedger;

pub(crate) struct SandboxEvents {
    sessions: Arc<SessionAuthority>,
    subscribers: Arc<SubscriberRegistry>,
    next: AtomicI64,
}

impl SandboxEvents {
    pub(crate) fn new(
        sessions: Arc<SessionAuthority>,
        subscribers: Arc<SubscriberRegistry>,
    ) -> Arc<Self> {
        Arc::new(Self {
            sessions,
            subscribers,
            next: AtomicI64::new(1),
        })
    }

    fn stdout(&self, user: &str, conversation: &str, turn: &str, text: String) {
        self.publish(
            user,
            conversation,
            turn,
            HarnessEvent::MessageDeltaEvent(MessageDeltaEvent {
                item_id: assistant_item_id(turn),
                kind: "message_delta".into(),
                text,
            }),
        );
    }

    fn turn(&self, user: &str, conversation: &str, turn: &str, status: TurnEventStatus) {
        self.publish(
            user,
            conversation,
            turn,
            HarnessEvent::TurnEvent(TurnEvent {
                kind: "turn".into(),
                native_turn_id: turn.into(),
                status,
            }),
        );
    }

    fn publish(&self, user: &str, conversation: &str, turn: &str, event: HarnessEvent) {
        let sequence = self.next.fetch_add(1, Ordering::Relaxed);
        let envelope = HarnessEventEnvelope {
            at: chrono::Utc::now().timestamp_millis(),
            binding_generation: Some(1),
            event,
            event_id: format!("{turn}-{sequence}"),
            exec_turn_id: Some(turn.into()),
            runtime: None,
            sequence,
            session_id: Some(conversation.into()),
        };
        let Ok(payload) = serde_json::to_value(envelope) else {
            tracing::warn!(target: "sandbox", "Sandbox transcript notification could not be encoded");
            return;
        };
        let user_id: Arc<str> = Arc::from(user);
        self.sessions
            .for_user_event_connections(user, |id, session_epoch| {
                self.subscribers.enqueue_account_owner(
                    id,
                    HARNESS_EVENT,
                    payload.clone(),
                    EventOwner {
                        user_id: user_id.clone(),
                        session_epoch,
                    },
                );
            });
    }
}

impl TurnLedger {
    pub(super) fn emit_turn_start(&self) {
        if let Some(events) = &self.events {
            events.turn(
                &self.user_id,
                &self.conversation_id,
                &self.turn_id,
                TurnEventStatus::Started,
            );
        }
    }

    pub(super) fn emit_turn_end(&self, terminal: TurnTerminalState) {
        if let Some(events) = &self.events {
            let status = match terminal {
                TurnTerminalState::Completed => TurnEventStatus::Completed,
                TurnTerminalState::Failed => TurnEventStatus::Failed,
                TurnTerminalState::Cancelled => TurnEventStatus::Cancelled,
                TurnTerminalState::Interrupted => TurnEventStatus::Interrupted,
            };
            events.turn(&self.user_id, &self.conversation_id, &self.turn_id, status);
        }
    }

    pub(super) fn emit_stdout(&self, chunk: &[u8]) {
        if let Some(events) = &self.events {
            if !chunk.is_empty() {
                events.stdout(
                    &self.user_id,
                    &self.conversation_id,
                    &self.turn_id,
                    String::from_utf8_lossy(chunk).into_owned(),
                );
            }
        }
    }

    pub(super) fn emit_diagnostic_activity(&self) {
        if let Some(events) = &self.events {
            // The process's diagnostic channel may contain privileged environment
            // or vendor details. Publish the bounded, content-free observation.
            events.publish(
                &self.user_id,
                &self.conversation_id,
                &self.turn_id,
                HarnessEvent::ActivityEvent(ActivityEvent {
                    item_id: format!("sbx-diagnostic-{}", self.turn_id),
                    kind: "activity".into(),
                    label: "Sandbox agent reported diagnostics".into(),
                    detail: None,
                    status: ActivityEventStatus::Succeeded,
                }),
            );
        }
    }
}

pub(super) fn assistant_item_id(turn: &str) -> String {
    format!("sbx-assistant-{turn}")
}
