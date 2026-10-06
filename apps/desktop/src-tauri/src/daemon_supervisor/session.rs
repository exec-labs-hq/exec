//! Durable native account publication and replay to the current daemon channel.
use exec_daemon::wire::WirePrincipal;
use exec_domain::reliability::ServiceError;

use super::{engine_unavailable, DaemonSupervisor};

pub(super) struct PublishedSession {
    pub(super) epoch: u64,
    pub(super) principal: Option<WirePrincipal>,
}

impl PublishedSession {
    pub(super) fn new(principal: Option<WirePrincipal>) -> Self {
        Self {
            epoch: 0,
            principal,
        }
    }

    fn publish_with(
        &mut self,
        principal: Option<WirePrincipal>,
        persist: impl FnOnce(Option<&str>) -> Result<(), ServiceError>,
        deliver: impl FnOnce(u64, Option<WirePrincipal>) -> Option<Result<(), ServiceError>>,
    ) -> Result<(), ServiceError> {
        let next_epoch =
            if self.principal.as_ref().map(identity) != principal.as_ref().map(identity) {
                self.epoch.checked_add(1).ok_or_else(engine_unavailable)?
            } else {
                self.epoch
            };
        if let Err(error) = persist(principal.as_ref().map(|value| value.user_id.as_str())) {
            // Local logout must never replay the previous account, even when
            // durable revocation fails and the caller needs to retry it.
            if principal.is_none() {
                self.epoch = next_epoch;
                self.principal = None;
                let _ = deliver(self.epoch, None);
            }
            return Err(error);
        }
        self.epoch = next_epoch;
        self.principal = principal.clone();
        // A disconnected channel is replayed on reconnect; durable auth is already valid.
        let _ = deliver(self.epoch, principal);
        Ok(())
    }
}

impl DaemonSupervisor {
    pub(crate) fn publish_principal(
        &self,
        principal: Option<WirePrincipal>,
    ) -> Result<(), ServiceError> {
        let result = self
            .session
            .lock()
            .map_err(|_| engine_unavailable())?
            .publish_with(
                principal,
                |user_id| {
                    exec_daemon::accounts::publish_native_account(&self.data_root, user_id)
                        .map_err(|_| engine_unavailable())
                },
                |epoch, principal| {
                    self.client().map(|client| {
                        client.update_session(epoch, principal).map_err(|_| {
                            self.clear_client();
                            engine_unavailable()
                        })
                    })
                },
            );
        if result.is_err() {
            self.clear_client();
        }
        result
    }
}

fn identity(principal: &WirePrincipal) -> (&str, Option<&str>, Option<&str>) {
    (
        &principal.user_id,
        principal.organization_id.as_deref(),
        principal.organization_role.as_deref(),
    )
}

#[cfg(test)]
mod tests;
