use super::{cloud_unavailable, shell_effect_unavailable, signed_out};
use crate::wire::{WireCredential, WireShellEffect, WireShellEffectResult};
use exec_domain::reliability::ServiceError;
use exec_domain::VerifiedPrincipal;
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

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

struct SessionState {
    connection_id: Option<String>,
    session_epoch: u64,
    principal: Option<VerifiedPrincipal>,
    controls: Option<Arc<dyn SessionControl>>,
    pending: HashMap<String, tokio::sync::oneshot::Sender<CredentialReply>>,
    pending_effects: HashMap<String, tokio::sync::oneshot::Sender<WireShellEffectResult>>,
}

enum CredentialReply {
    Available(WireCredential),
    Unavailable,
}

impl Default for SessionAuthority {
    fn default() -> Self {
        Self {
            state: Mutex::new(SessionState {
                connection_id: None,
                session_epoch: 0,
                principal: None,
                controls: None,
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

    /// Binds a newly authenticated channel and cancels credential waits owned
    /// by a prior channel. The connection id makes a late disconnect harmless.
    pub fn bind(
        &self,
        connection_id: String,
        principal: Option<VerifiedPrincipal>,
        session_epoch: u64,
        controls: Arc<dyn SessionControl>,
    ) {
        let mut state = lock(&self.state);
        cancel_pending(&mut state);
        state.connection_id = Some(connection_id);
        state.session_epoch = session_epoch;
        state.principal = principal;
        state.controls = Some(controls);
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
        if state.connection_id.as_deref() != Some(connection_id)
            || session_epoch < state.session_epoch
        {
            return;
        }
        cancel_pending(&mut state);
        state.session_epoch = session_epoch;
        state.principal = principal;
    }

    pub fn unbind(&self, connection_id: &str) {
        let mut state = lock(&self.state);
        if state.connection_id.as_deref() == Some(connection_id) {
            cancel_pending(&mut state);
            state.connection_id = None;
            state.principal = None;
            state.controls = None;
        }
    }

    pub fn accepts_update(&self, connection_id: &str, epoch: u64) -> bool {
        let state = lock(&self.state);
        state.connection_id.as_deref() == Some(connection_id) && epoch >= state.session_epoch
    }

    pub fn principal(&self) -> Option<VerifiedPrincipal> {
        lock(&self.state).principal.clone()
    }

    /// Returns the principal only while this exact channel is still the active
    /// native shell. Queued work from a disconnected or superseded channel
    /// therefore cannot run under a later account's authority.
    pub fn principal_for(&self, connection_id: &str) -> Option<VerifiedPrincipal> {
        let state = lock(&self.state);
        (state.connection_id.as_deref() == Some(connection_id))
            .then(|| state.principal.clone())
            .flatten()
    }

    /// Requests a credential at the last responsible moment. The wait is
    /// bounded, response-correlated, and tied to both connection and account
    /// epoch. A token is returned only to the caller that immediately uses it.
    pub(super) async fn credential(&self) -> Result<WireCredential, ServiceError> {
        let request_id = format!(
            "credential-{}",
            self.next_request.fetch_add(1, Ordering::Relaxed)
        );
        let (sender, receiver) = tokio::sync::oneshot::channel();
        let epoch = {
            let mut state = lock(&self.state);
            let Some(_) = state.principal else {
                return Err(signed_out());
            };
            let Some(controls) = state.controls.clone() else {
                return Err(cloud_unavailable());
            };
            let epoch = state.session_epoch;
            state.pending.insert(request_id.clone(), sender);
            if !controls.request_credential(request_id.clone(), epoch, MIN_CREDENTIAL_VALIDITY_MS) {
                state.pending.remove(&request_id);
                return Err(cloud_unavailable());
            }
            epoch
        };

        let reply = tokio::time::timeout(CREDENTIAL_WAIT, receiver)
            .await
            .ok()
            .and_then(Result::ok)
            .ok_or_else(cloud_unavailable)?;
        match reply {
            CredentialReply::Available(credential)
                if credential.expires_at_ms.saturating_sub(now_ms())
                    >= MIN_CREDENTIAL_VALIDITY_MS =>
            {
                // `epoch` is deliberately captured before the await. A session
                // switch invalidates pending waiters, but verify again to close
                // the tiny race between response delivery and API admission.
                if lock(&self.state).session_epoch != epoch {
                    return Err(signed_out());
                }
                Ok(credential)
            }
            CredentialReply::Available(_) | CredentialReply::Unavailable => {
                Err(cloud_unavailable())
            }
        }
    }

    pub fn accept_credential(
        &self,
        connection_id: &str,
        request_id: String,
        session_epoch: u64,
        credential: Option<WireCredential>,
    ) {
        let mut state = lock(&self.state);
        if state.connection_id.as_deref() != Some(connection_id)
            || state.session_epoch != session_epoch
        {
            return;
        }
        if let Some(sender) = state.pending.remove(&request_id) {
            let _ = sender.send(match credential {
                Some(credential) => CredentialReply::Available(credential),
                None => CredentialReply::Unavailable,
            });
        }
    }

    /// Delegates a narrowly defined OS capability to the native shell. The
    /// initiating command has already resolved and authorized every daemon
    /// owned resource; the shell receives only the concrete effect to show or
    /// perform. A disconnect, account transition, or stalled dialog is finite.
    pub async fn shell_effect(
        &self,
        effect: WireShellEffect,
    ) -> Result<WireShellEffectResult, ServiceError> {
        let request_id = format!(
            "shell-effect-{}",
            self.next_request.fetch_add(1, Ordering::Relaxed)
        );
        let (sender, receiver) = tokio::sync::oneshot::channel();
        let epoch = {
            let mut state = lock(&self.state);
            if state.principal.is_none() {
                return Err(signed_out());
            }
            let Some(controls) = state.controls.clone() else {
                return Err(shell_effect_unavailable());
            };
            let epoch = state.session_epoch;
            state.pending_effects.insert(request_id.clone(), sender);
            if !controls.request_shell_effect(request_id.clone(), epoch, effect) {
                state.pending_effects.remove(&request_id);
                return Err(shell_effect_unavailable());
            }
            epoch
        };

        let result = tokio::time::timeout(SHELL_EFFECT_WAIT, receiver)
            .await
            .ok()
            .and_then(Result::ok)
            .ok_or_else(shell_effect_unavailable)?;
        if lock(&self.state).session_epoch != epoch {
            return Err(signed_out());
        }
        Ok(result)
    }

    pub fn accept_shell_effect(
        &self,
        connection_id: &str,
        request_id: String,
        session_epoch: u64,
        result: WireShellEffectResult,
    ) {
        let mut state = lock(&self.state);
        if state.connection_id.as_deref() != Some(connection_id)
            || state.session_epoch != session_epoch
        {
            return;
        }
        if let Some(sender) = state.pending_effects.remove(&request_id) {
            let _ = sender.send(result);
        }
    }
}

fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|error| error.into_inner())
}

fn cancel_pending(state: &mut SessionState) {
    state.pending.clear();
    state.pending_effects.clear();
}

pub(super) fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}
