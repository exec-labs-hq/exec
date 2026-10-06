//! Credential wait ownership is released on timeout, cancellation, and completion.
use super::*;

const MAX_PENDING_CREDENTIALS: usize = 64;

impl SessionAuthority {
    /// Requests a credential at the last responsible moment. The wait is
    /// bounded, response-correlated, and tied to both connection and account
    /// epoch. A token is returned only to the caller that immediately uses it.
    pub(in crate::capabilities) async fn credential(&self) -> Result<WireCredential, ServiceError> {
        self.credential_with_wait(CREDENTIAL_WAIT).await
    }

    pub(super) async fn credential_with_wait(
        &self,
        wait: Duration,
    ) -> Result<WireCredential, ServiceError> {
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
            if state.pending.len() >= MAX_PENDING_CREDENTIALS {
                return Err(cloud_unavailable());
            }
            let epoch = state.session_epoch;
            state.pending.insert(request_id.clone(), sender);
            if !controls.request_credential(request_id.clone(), epoch, MIN_CREDENTIAL_VALIDITY_MS) {
                state.pending.remove(&request_id);
                return Err(cloud_unavailable());
            }
            epoch
        };

        let _pending = PendingCredential {
            authority: self,
            request_id,
        };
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
