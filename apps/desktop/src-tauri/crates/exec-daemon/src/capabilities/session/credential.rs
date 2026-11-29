//! Credential wait ownership is released on timeout, cancellation, and completion.
use super::*;
use crate::wire::WireCredential;
use exec_domain::cloud_api::CloudApiClient;

const MAX_PENDING_CREDENTIALS: usize = 64;

pub(in crate::capabilities) struct SessionCredential {
    pub(in crate::capabilities) bearer: String,
    expires_at_ms: i64,
    pub(in crate::capabilities) issuer: Option<Arc<CloudApiClient>>,
}

impl SessionAuthority {
    /// Requests a credential at the last responsible moment. The wait is
    /// bounded, response-correlated, and tied to both connection and account
    /// epoch. A token is returned only to the caller that immediately uses it.
    pub(in crate::capabilities) async fn credential(
        &self,
    ) -> Result<SessionCredential, ServiceError> {
        self.credential_with_wait(CREDENTIAL_WAIT).await
    }

    pub(super) async fn credential_with_wait(
        &self,
        wait: Duration,
    ) -> Result<SessionCredential, ServiceError> {
        let request_id = format!(
            "credential-{}",
            self.next_request.fetch_add(1, Ordering::Relaxed)
        );
        let (sender, receiver) = tokio::sync::oneshot::channel();
        let (target, epoch, controls) = {
            let mut state = lock(&self.state);
            let Some((target, controls, epoch)) = state.target() else {
                return Err(signed_out());
            };
            if state.pending.len() >= MAX_PENDING_CREDENTIALS {
                return Err(cloud_unavailable());
            }
            state.pending.insert(
                request_id.clone(),
                Pending {
                    connection_id: target.clone(),
                    epoch,
                    sender,
                },
            );
            (target, epoch, controls)
        };

        let _pending = PendingCredential {
            authority: self,
            request_id: request_id.clone(),
        };
        // A runner can answer synchronously. Invoke its control outside the
        // connection-state lock so the correlated reply can reacquire it.
        if !controls.request_credential(request_id, epoch, MIN_CREDENTIAL_VALIDITY_MS) {
            return Err(cloud_unavailable());
        }
        let reply = tokio::time::timeout(wait, receiver)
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
                if !lock(&self.state).is_current(&target, epoch) {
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
        self.accept_bound_credential(
            connection_id,
            request_id,
            session_epoch,
            credential.map(|wire| SessionCredential {
                bearer: wire.bearer,
                expires_at_ms: wire.expires_at_ms,
                issuer: None,
            }),
        );
    }

    pub(crate) fn accept_runner_credential(
        &self,
        connection_id: &str,
        request_id: String,
        session_epoch: u64,
        credential: WireCredential,
        issuer: Arc<CloudApiClient>,
    ) {
        self.accept_bound_credential(
            connection_id,
            request_id,
            session_epoch,
            Some(SessionCredential {
                bearer: credential.bearer,
                expires_at_ms: credential.expires_at_ms,
                issuer: Some(issuer),
            }),
        );
    }

    fn accept_bound_credential(
        &self,
        connection_id: &str,
        request_id: String,
        session_epoch: u64,
        credential: Option<SessionCredential>,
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

    pub async fn shell_effect(
        &self,
        effect: WireShellEffect,
    ) -> Result<WireShellEffectResult, ServiceError> {
        let request_id = format!(
            "shell-effect-{}",
            self.next_request.fetch_add(1, Ordering::Relaxed)
        );
        let (sender, receiver) = tokio::sync::oneshot::channel();
        let (target, epoch) = {
            let mut state = lock(&self.state);
            let Some((target, controls, epoch)) = state.target() else {
                return Err(signed_out());
            };
            state.pending_effects.insert(
                request_id.clone(),
                Pending {
                    connection_id: target.clone(),
                    epoch,
                    sender,
                },
            );
            if !controls.request_shell_effect(request_id.clone(), epoch, effect) {
                state.pending_effects.remove(&request_id);
                return Err(shell_effect_unavailable());
            }
            (target, epoch)
        };

        let waited = tokio::time::timeout(SHELL_EFFECT_WAIT, receiver).await;
        lock(&self.state).pending_effects.remove(&request_id);
        let result = waited
            .ok()
            .and_then(Result::ok)
            .ok_or_else(shell_effect_unavailable)?;
        if !lock(&self.state).is_current(&target, epoch) {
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
        let pinned = state
            .pending_effects
            .get(&request_id)
            .is_some_and(|p| p.connection_id == connection_id && p.epoch == session_epoch);
        if !pinned || !state.is_current(connection_id, session_epoch) {
            return;
        }
        if let Some(pending) = state.pending_effects.remove(&request_id) {
            let _ = pending.sender.send(result);
        }
    }
}

struct PendingCredential<'a> {
    authority: &'a SessionAuthority,
    request_id: String,
}

impl Drop for PendingCredential<'_> {
    fn drop(&mut self) {
        lock(&self.authority.state).pending.remove(&self.request_id);
    }
}
