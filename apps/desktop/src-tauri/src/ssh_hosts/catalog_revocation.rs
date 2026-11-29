//! Durable removal intent and operation admission for saved SSH hosts.

use super::{find_owned_index, ServiceError, SshHostCatalog, StoredSshHost};

impl SshHostCatalog {
    pub(in crate::ssh_hosts) fn get_for_use(
        &self,
        user_id: &str,
        host_id: &str,
    ) -> Result<StoredSshHost, ServiceError> {
        let host = self.get_for_user(user_id, host_id)?;
        if host.revocation_pending_at_ms.is_some() {
            return Err(crate::ssh_hosts::revocations::revocation_pending());
        }
        Ok(host)
    }

    pub(in crate::ssh_hosts) fn mark_revocation_pending(
        &self,
        user_id: &str,
        host_id: &str,
    ) -> Result<(), ServiceError> {
        let mut guard = self.state.lock().map_err(|_| ServiceError::internal())?;
        let idx = find_owned_index(&guard.hosts, user_id, host_id)?;
        if guard.hosts[idx].revocation_pending_at_ms.is_none() {
            let now = chrono::Utc::now().timestamp_millis();
            guard.hosts[idx].revocation_pending_at_ms = Some(now);
            let updated = guard.hosts[idx].clone();
            if let Err(error) = self.bump_and_persist(&mut guard, updated) {
                guard.hosts[idx].revocation_pending_at_ms = None;
                return Err(error);
            }
        }
        Ok(())
    }
}
