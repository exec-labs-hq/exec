use super::{RunnerLeaseManager, RUNNER_CONNECTION_ID};
use crate::capabilities::SessionControl;
use crate::wire::{WireCredential, WireShellEffect};

impl SessionControl for RunnerLeaseManager {
    fn request_credential(
        &self,
        request_id: String,
        session_epoch: u64,
        min_validity_ms: i64,
    ) -> bool {
        let now = chrono::Utc::now().timestamp_millis();
        let (credential, issuer) = {
            let state = self.state.lock().unwrap_or_else(|error| error.into_inner());
            let Some(record) = &state.record else {
                return false;
            };
            if !state.active
                || state.epoch != session_epoch
                || record.lease_token.is_empty()
                || record.lease_expires_at_ms <= now
                || record.lease_expires_at_ms.saturating_sub(now) < min_validity_ms
            {
                return false;
            }
            let Some(issuer) = &state.issuer else {
                return false;
            };
            (
                WireCredential {
                    bearer: record.lease_token.clone(),
                    expires_at_ms: record.lease_expires_at_ms,
                },
                issuer.clone(),
            )
        };
        self.session.accept_runner_credential(
            RUNNER_CONNECTION_ID,
            request_id,
            session_epoch,
            credential,
            issuer,
        );
        true
    }

    fn request_shell_effect(&self, _id: String, _epoch: u64, _effect: WireShellEffect) -> bool {
        false
    }
}
