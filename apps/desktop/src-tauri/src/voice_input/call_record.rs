//! Records what happened on a spoken call, in order, without ever slowing the call down.
//!
//! Why: the database belongs to the core service, so the shell cannot write call and usage rows
//! itself. Each event is queued here and one worker sends them to the core, in the order they
//! happened, because a usage row refers to the call it belongs to. The queue is bounded: a core
//! that is away for long reports overflow rather than growing, and a
//! voice call never waits on it.

use exec_daemon::wire::WirePrincipal;
use std::sync::mpsc::{sync_channel, SyncSender, TrySendError};
use std::sync::{Arc, Mutex};

#[path = "call_record_owners.rs"]
mod owners;
use owners::CallOwners;
use std::time::Duration;

use tauri::{AppHandle, Manager};

use super::protocol::{
    RealtimeSessionEndedMessage, RealtimeSessionStartedMessage, RealtimeUsageMessage,
};
use crate::daemon_supervisor::DaemonSupervisor;

/// Calls are a handful of events each. This is far more than a busy minute produces.
const QUEUE: usize = 256;
const RETRY_AFTER: Duration = Duration::from_millis(750);

#[derive(Clone)]
pub(super) struct CallRecorder {
    tx: SyncSender<OwnedRecord>,
    owners: Arc<Mutex<CallOwners>>,
    app: AppHandle,
}

impl CallRecorder {
    pub(super) fn transcript_owner(&self, session_id: &str) -> Option<String> {
        self.owners
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .call_owner(session_id)
            .map(|principal| principal.user_id)
    }

    pub(super) fn spawn(app: AppHandle) -> Self {
        let (tx, rx) = sync_channel::<OwnedRecord>(QUEUE);
        let app_for_worker = app.clone();
        std::thread::Builder::new()
            .name("voice-call-record".into())
            .spawn(move || {
                for payload in rx {
                    send_with_one_retry(&app_for_worker, payload);
                }
            })
            .expect("the call recorder thread starts");
        Self {
            tx,
            owners: Arc::default(),
            app,
        }
    }

    /// Called only by native auth publication, before the token is sent to the voice host.
    pub(super) fn retain_auth(&self, generation: u64) -> bool {
        let principal = self
            .app
            .try_state::<Arc<DaemonSupervisor>>()
            .and_then(|supervisor| supervisor.voice_record_owner());
        let Some(principal) = principal else {
            return false;
        };
        self.owners
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .retain_auth(generation, principal)
    }

    pub(super) fn record(&self, payload: serde_json::Value) {
        let owner = self
            .owners
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .owner(&payload);
        let Some(owner) = owner else {
            tracing::warn!(target: "voice-input", "call record has no admitted native owner");
            return;
        };
        let payload = daemon_payload(payload);
        match self.tx.try_send(OwnedRecord { owner, payload }) {
            Ok(()) => {}
            Err(TrySendError::Full(_)) => {
                tracing::warn!(target: "voice-input", "call record queue is full, one event was dropped");
            }
            Err(TrySendError::Disconnected(_)) => {}
        }
    }
}

struct OwnedRecord {
    owner: WirePrincipal,
    payload: serde_json::Value,
}

fn send_with_one_retry(app: &AppHandle, record: OwnedRecord) {
    for attempt in 0..2 {
        let Some(supervisor) = app.try_state::<Arc<DaemonSupervisor>>() else {
            return;
        };
        match supervisor
            .inner()
            .clone()
            .record_voice(record.owner.clone(), record.payload.clone())
        {
            Ok(_) => {
                // Only now is the usage in the outbox, so this is the moment a drain can find it.
                if record.payload["kind"] == "usage" {
                    crate::usage_sync::schedule(app.clone());
                }
                return;
            }
            Err(error) if attempt == 0 && error.retryable => std::thread::sleep(RETRY_AFTER),
            Err(error) => {
                tracing::warn!(target: "voice-input", code = %error.code, "call record failed");
                return;
            }
        }
    }
}

/// The core's call-record schema is strict, so native-only admission metadata stops here.
fn daemon_payload(mut payload: serde_json::Value) -> serde_json::Value {
    if let Some(fields) = payload.as_object_mut() {
        fields.remove("auth_generation");
    }
    payload
}

pub(super) fn started(message: &RealtimeSessionStartedMessage) -> serde_json::Value {
    let mut value = serde_json::json!({
        "kind": "session_started",
        "id": message.realtime_session_id,
        "provider": message.provider,
        "model": message.model,
        "voice": message.voice,
        "surface": message.surface,
        "started_at": message.started_at,
        "auth_generation": message.auth_generation,
    });
    if let Some(conversation_id) = &message.conversation_id {
        value["conversation_id"] = conversation_id.clone().into();
    }
    if let Some(predecessor_id) = &message.predecessor_id {
        value["predecessor_id"] = predecessor_id.clone().into();
    }
    value
}

pub(super) fn ended(message: &RealtimeSessionEndedMessage) -> serde_json::Value {
    serde_json::json!({
        "kind": "session_ended",
        "id": message.realtime_session_id,
        "reason": message.reason,
        "ended_at": message.ended_at,
    })
}

pub(super) fn usage(message: &RealtimeUsageMessage) -> serde_json::Value {
    serde_json::json!({
        "kind": "usage",
        "request_id": message.request_id,
        "realtime_session_id": message.realtime_session_id,
        "provider": message.provider,
        "model": message.model,
        "input_tokens": message.input_tokens,
        "output_tokens": message.output_tokens,
        "cached_read_tokens": message.cached_read_tokens,
        "audio_input_tokens": message.audio_input_tokens,
        "audio_output_tokens": message.audio_output_tokens,
        "total_tokens": message.total_tokens,
        "audio_input_ms": message.audio_input_ms.unwrap_or(0),
        "created_at": message.created_at,
    })
}

#[cfg(test)]
#[path = "call_record_tests.rs"]
mod tests;
