//! Account and connection-generation fences for asynchronous host operations.

use std::sync::atomic::Ordering;
use std::sync::Arc;

use exec_daemon::client::DaemonClient;
use exec_domain::reliability::ServiceError;

use super::router::{HostRuntimeSlot, SshHostRouter};
use super::types::SshHostState;

#[derive(Clone, Debug, Eq, PartialEq)]
pub(super) struct ConnectionStamp {
    pub(super) user_id: String,
    pub(super) host_id: String,
    pub(super) auth_epoch: u64,
    pub(super) generation: u64,
}

impl ConnectionStamp {
    pub(super) fn same_account_host(&self, other: &Self) -> bool {
        self.user_id == other.user_id
            && self.auth_epoch == other.auth_epoch
            && self.host_id == other.host_id
    }
}

pub(super) fn stale_connection() -> ServiceError {
    ServiceError::new(
        "host_connection_changed",
        "The SSH connection changed. Try again.",
        true,
    )
}

impl SshHostRouter {
    pub(super) fn commit_for_account<T>(
        &self,
        user_id: &str,
        auth_epoch: u64,
        commit: impl FnOnce() -> Result<T, ServiceError>,
    ) -> Result<T, ServiceError> {
        self.auth.commit_in_epoch(auth_epoch, || {
            if self.auth.current_user_id().as_deref() != Some(user_id) {
                return Err(stale_connection());
            }
            commit()
        })
    }

    pub(super) fn reserve_connection<T>(
        &self,
        user_id: &str,
        auth_epoch: u64,
        prepare: impl FnOnce() -> Result<(String, T), ServiceError>,
    ) -> Result<(ConnectionStamp, T), ServiceError> {
        let (stamp, value, previous) = self.commit_for_account(user_id, auth_epoch, || {
            let mut slots = self.slots.lock().map_err(|_| ServiceError::internal())?;
            if self.stopped.load(Ordering::Relaxed) {
                return Err(stale_connection());
            }
            let generation = self.next_connection_generation()?;
            let (host_id, value) = prepare()?;
            self.catalog.get_for_use(user_id, &host_id)?;
            let stamp = ConnectionStamp {
                user_id: user_id.to_owned(),
                host_id,
                auth_epoch,
                generation,
            };
            let previous = slots.insert(
                stamp.host_id.clone(),
                HostRuntimeSlot {
                    stamp: stamp.clone(),
                    state: SshHostState::Bootstrapping,
                    status_message: None,
                    client: None,
                },
            );
            self.emit_hosts_changed(Some(&stamp.host_id));
            Ok((stamp, value, previous))
        })?;
        if let Some(client) = previous.and_then(|slot| slot.client) {
            client.close();
        }
        Ok((stamp, value))
    }

    pub(super) fn next_connection_generation(&self) -> Result<u64, ServiceError> {
        self.generation
            .try_update(Ordering::Relaxed, Ordering::Relaxed, |generation| {
                generation.checked_add(1)
            })
            .map_err(|_| ServiceError::internal())
    }

    pub(super) fn with_slot<T>(
        &self,
        stamp: &ConnectionStamp,
        current: impl FnOnce(&mut HostRuntimeSlot) -> Result<T, ServiceError>,
    ) -> Result<T, ServiceError> {
        self.commit_for_account(&stamp.user_id, stamp.auth_epoch, || {
            let mut slots = self.slots.lock().map_err(|_| ServiceError::internal())?;
            let slot = slots
                .get_mut(&stamp.host_id)
                .filter(|slot| slot.stamp == *stamp)
                .ok_or_else(stale_connection)?;
            current(slot)
        })
    }

    pub(super) fn with_attempt<T>(
        &self,
        stamp: &ConnectionStamp,
        current: impl FnOnce(&mut HostRuntimeSlot) -> Result<T, ServiceError>,
    ) -> Result<T, ServiceError> {
        self.with_slot(stamp, |slot| {
            if !matches!(
                slot.state,
                SshHostState::Bootstrapping | SshHostState::Reconnecting
            ) {
                return Err(stale_connection());
            }
            current(slot)
        })
    }

    pub(super) fn with_connected<T>(
        &self,
        stamp: &ConnectionStamp,
        current: impl FnOnce() -> Result<T, ServiceError>,
    ) -> Result<T, ServiceError> {
        self.with_slot(stamp, |slot| {
            if slot.state != SshHostState::Connected || slot.client.is_none() {
                return Err(stale_connection());
            }
            current()
        })
    }

    pub(super) fn install_connected_client(
        self: &Arc<Self>,
        stamp: &ConnectionStamp,
        client: Arc<DaemonClient>,
        finalize: impl FnOnce() -> Result<(), ServiceError>,
    ) -> Result<(), ServiceError> {
        let result = (|| {
            let _consent = self
                .catalog
                .computer_consent
                .lock()
                .map_err(|_| ServiceError::internal())?;
            let acknowledged = self.consent_before_install(stamp, &client)?;
            self.with_attempt(stamp, |slot| {
                // A catalog removal can retire the endpoint while its connection opens.
                self.catalog.get_for_use(&stamp.user_id, &stamp.host_id)?;
                finalize()?;
                if let Some(acknowledged) = acknowledged {
                    self.record_consent(stamp, acknowledged)?;
                }
                slot.state = SshHostState::Connected;
                slot.status_message = None;
                slot.client = Some(client.clone());
                self.emit_hosts_changed(Some(&stamp.host_id));
                Ok(())
            })
        })();
        if result.is_err() {
            client.close();
        }
        result?;
        self.spawn_event_pump(stamp.clone(), client);
        Ok(())
    }

    pub(super) fn finish_failed_attempt(
        &self,
        stamp: &ConnectionStamp,
        state: SshHostState,
        message: String,
    ) -> bool {
        self.with_attempt(stamp, |slot| {
            slot.state = state;
            slot.status_message = Some(message);
            self.emit_hosts_changed(Some(&stamp.host_id));
            Ok(())
        })
        .is_ok()
    }
}
