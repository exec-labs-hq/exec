use super::{cloud_unavailable, shell_effect_unavailable, signed_out};
use crate::wire::{WireCredential, WireShellEffect, WireShellEffectResult};
use exec_domain::reliability::ServiceError;
use exec_domain::VerifiedPrincipal;
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

mod connections;
mod credential;

use connections::{BoundConnection, Pending, SessionState};

const CREDENTIAL_WAIT: Duration = Duration::from_secs(25);
pub(super) const MIN_CREDENTIAL_VALIDITY_MS: i64 = 30_000;
const SHELL_EFFECT_WAIT: Duration = Duration::from_secs(120);

/// The transport-owned, bounded route back to the trusted native shell.
///
/// Keeping this as a narrow trait prevents domain capabilities from depending
/// on a socket writer or on the wire's other message types.
pub trait SessionControl: Send + Sync {
    fn request_credential(
        &self,
        request_id: String,
        session_epoch: u64,
        min_validity_ms: i64,
    ) -> bool;

    fn request_shell_effect(
        &self,
        request_id: String,
        session_epoch: u64,
        effect: WireShellEffect,
    ) -> bool;
}

/// Shared native-session state for the one desktop shell that owns this local
/// daemon. Its fields are intentionally ephemeral: an execd restart cannot
/// impersonate a prior account and no bearer credential reaches SQLite.
pub struct SessionAuthority {
    state: Mutex<SessionState>,
    next_request: AtomicU64,
}

const MAX_BOUND_CONNECTIONS: usize = 16;

enum CredentialReply {
    Available(WireCredential),
    Unavailable,
}

impl Default for SessionAuthority {
    fn default() -> Self {
        Self {
            state: Mutex::new(SessionState {
                connections: Vec::new(),
                pending: HashMap::new(),
                pending_effects: HashMap::new(),
            }),
            next_request: AtomicU64::new(1),
        }
    }
}

impl SessionAuthority {
    pub fn new() -> Arc<Self> {
        Arc::new(Self::default())
    }

    /// Binds a native local channel as passive. It becomes the shell only when
    /// it declares itself with [`Self::mark_responder`]. Pending waits are
    /// cancelled only when a signed-in bind changes the effective session, and
    /// a passive channel never strips a shell's account.
    pub fn bind(
        &self,
        connection_id: String,
        principal: Option<VerifiedPrincipal>,
        session_epoch: u64,
        controls: Arc<dyn SessionControl>,
    ) {
        let mut state = lock(&self.state);
        let before = state.identity();
        state.drop_pending_for(&connection_id);
        state
            .connections
            .retain(|entry| entry.connection_id != connection_id);
        if principal.is_some() {
            for entry in &mut state.connections {
                if entry.principal != principal && !entry.responder {
                    entry.principal = None;
                }
            }
        }
        if state.connections.len() >= MAX_BOUND_CONNECTIONS {
            let index = state.eviction_index();
            let evicted = state.connections.remove(index);
            state.drop_pending_for(&evicted.connection_id);
        }
        state.connections.push(BoundConnection {
            connection_id,
            session_epoch,
            principal: principal.clone(),
            controls,
            responder: false,
        });
        // An unsigned bind cannot move the signed-in authority, so comparing the
        // effective identity is enough to leave a shell's in-flight waits alone.
        if state.identity() != before {
            state.cancel_pending();
        }
    }

    /// Declares a bound channel the native shell: it answers credential and
    /// effect requests, and from now on it outranks passive clients.
    pub fn mark_responder(&self, connection_id: &str) {
        let mut state = lock(&self.state);
        let before = state.identity();
        let Some(entry) = state
            .connections
            .iter_mut()
            .find(|entry| entry.connection_id == connection_id)
        else {
            return;
        };
        entry.responder = true;
        if state.identity() != before {
            state.cancel_pending();
        }
    }

    /// Publishes a sign-in, account switch, workspace switch, or sign-out from
    /// the native shell. An old epoch may never overwrite a newer session.
    pub fn update(
        &self,
        connection_id: &str,
        session_epoch: u64,
        principal: Option<VerifiedPrincipal>,
    ) {
        let mut state = lock(&self.state);
        let Some(index) = state
            .connections
            .iter()
            .position(|entry| entry.connection_id == connection_id)
        else {
            return;
        };
        if session_epoch < state.connections[index].session_epoch {
            return;
        }
        let before = state.identity();
        let changed = state.connections[index].session_epoch != session_epoch
            || state.connections[index].principal != principal;
        state.connections[index].session_epoch = session_epoch;
        state.connections[index].principal = principal.clone();
        if changed {
            let responder = state.connections[index].responder;
            for (other, entry) in state.connections.iter_mut().enumerate() {
                if other != index && entry.principal != principal && (responder || !entry.responder)
                {
                    entry.principal = None;
                }
            }
            if state.identity() != before {
                state.cancel_pending();
            }
        }
    }

    pub fn unbind(&self, connection_id: &str) {
        let mut state = lock(&self.state);
        let before = state.identity();
        let before_len = state.connections.len();
        state
            .connections
            .retain(|entry| entry.connection_id != connection_id);
        if state.connections.len() != before_len {
            state.drop_pending_for(connection_id);
            if state.identity() != before {
                state.cancel_pending();
            }
        }
    }

    /// Test-only view of which channels declared themselves the native shell.
    #[cfg(test)]
    pub(crate) fn responder_ids(&self) -> Vec<String> {
        let state = lock(&self.state);
        let ids = state.connections.iter().filter(|entry| entry.responder);
        ids.map(|entry| entry.connection_id.clone()).collect()
    }

    pub fn accepts_update(&self, connection_id: &str, epoch: u64) -> bool {
        let state = lock(&self.state);
        state
            .connections
            .iter()
            .any(|entry| entry.connection_id == connection_id && epoch >= entry.session_epoch)
    }

    /// Proof of the physical native channel remains valid while the person is signed out.
    pub(crate) fn is_native_connection(&self, connection_id: &str) -> bool {
        lock(&self.state)
            .connections
            .iter()
            .any(|entry| entry.connection_id == connection_id)
    }

    pub fn principal(&self) -> Option<VerifiedPrincipal> {
        lock(&self.state).active().and_then(|c| c.principal.clone())
    }

    /// Returns the principal only while this exact channel is still bound.
    pub fn principal_for(&self, connection_id: &str) -> Option<VerifiedPrincipal> {
        lock(&self.state)
            .connections
            .iter()
            .find(|entry| entry.connection_id == connection_id)
            .and_then(|entry| entry.principal.clone())
    }

    pub(crate) fn with_native_principal<T>(
        &self,
        connection_id: &str,
        principal: &VerifiedPrincipal,
        work: impl FnOnce() -> Result<T, ServiceError>,
    ) -> Result<T, ServiceError> {
        let state = self.state.try_lock().map_err(|_| {
            ServiceError::new(
                "native_settings_busy",
                "Exec is applying another change. Try again.",
                true,
            )
        })?;
        if !state.connections.iter().any(|entry| {
            entry.connection_id == connection_id && entry.principal.as_ref() == Some(principal)
        }) {
            return Err(signed_out());
        }
        work()
    }

    pub fn accept_credential(
        &self,
        connection_id: &str,
        request_id: String,
        session_epoch: u64,
        credential: Option<WireCredential>,
    ) {
        let mut state = lock(&self.state);
        let pinned = state
            .pending
            .get(&request_id)
            .is_some_and(|p| p.connection_id == connection_id && p.epoch == session_epoch);
        if !pinned || !state.is_current(connection_id, session_epoch) {
            return;
        }
        if let Some(pending) = state.pending.remove(&request_id) {
            let _ = pending.sender.send(match credential {
                Some(credential) => CredentialReply::Available(credential),
                None => CredentialReply::Unavailable,
            });
        }
    }
}

fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|error| error.into_inner())
}

pub(super) fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

#[cfg(test)]
mod pending_tests;
#[cfg(test)]
mod routing_tests;
