//! Existing client bindings retain their admitted process until cleanup is proven.
use super::*;
use crate::studio::host::Connection;

#[derive(Clone)]
pub(crate) enum ClientBinding {
    Active {
        generation: u64,
        host: Arc<Connection>,
    },
    Closing {
        generation: u64,
        owner: u64,
        dispatched: bool,
        host: Arc<Connection>,
    },
}

impl ClientBinding {
    pub(crate) fn active(&self, generation: u64) -> bool {
        matches!(self,Self::Active {generation:admitted,host}
            if *admitted==generation && host.alive.load(Ordering::Acquire))
    }

    fn host(&self) -> &Arc<Connection> {
        match self {
            Self::Active { host, .. } | Self::Closing { host, .. } => host,
        }
    }
}

impl Project {
    /// Returns whether this invocation acquired a new client binding.
    pub(crate) fn bind_client(
        &self,
        client_id: &str,
        generation: u64,
        host: Arc<Connection>,
    ) -> Result<bool, ServiceError> {
        if client_id.is_empty()
            || client_id.len() > 128
            || host.generation != generation
            || !host.alive.load(Ordering::Acquire)
        {
            return Err(errors::invalid());
        }
        let mut clients = self.clients.lock().map_err(|_| errors::unavailable())?;
        if let Some(previous) = clients.get(client_id) {
            match previous {
                ClientBinding::Closing { .. } => return Err(errors::busy()),
                ClientBinding::Active {
                    generation: previous_generation,
                    host: previous_host,
                } if *previous_generation == generation && Arc::ptr_eq(previous_host, &host) => {
                    return Ok(false)
                }
                _ if !previous.host().has_exited() => return Err(errors::busy()),
                _ => {}
            }
        } else if clients.len() >= 64 {
            return Err(errors::busy());
        }
        clients.insert(
            client_id.to_owned(),
            ClientBinding::Active { generation, host },
        );
        self.generation.store(generation, Ordering::Release);
        Ok(true)
    }

    pub(crate) fn retire_client(
        &self,
        client_id: &str,
        sequence: &AtomicU64,
    ) -> Result<(), ServiceError> {
        let mut clients = self.clients.lock().map_err(|_| errors::unavailable())?;
        let binding = clients.get_mut(client_id).ok_or_else(not_open)?;
        if matches!(binding, ClientBinding::Closing { .. }) {
            return Ok(());
        }
        let ClientBinding::Active { generation, host } = binding else {
            return Err(errors::unavailable());
        };
        let owner = sequence
            .try_update(Ordering::AcqRel, Ordering::Acquire, |value| {
                value.checked_add(1)
            })
            .map_err(|_| errors::unavailable())?
            + 1;
        *binding = ClientBinding::Closing {
            generation: *generation,
            owner,
            dispatched: false,
            host: host.clone(),
        };
        Ok(())
    }

    /// Actual process exit is sufficient even if no correlated close could be queued.
    pub(crate) fn reap_dead_clients(&self) {
        if let Ok(mut clients) = self.clients.lock() {
            clients.retain(|_, binding| !binding.host().has_exited());
        }
    }
}

impl StudioState {
    // Revocation does not require a surviving directory, daemon response or healthy host.
    pub(crate) fn retire_client(&self, id: &str, client_id: &str) -> Result<(), ServiceError> {
        let project = self
            .projects
            .lock()
            .map_err(|_| errors::unavailable())?
            .get(id)
            .cloned()
            .ok_or_else(not_open)?;
        self.require_epoch(project.grant.local_epoch)?;
        let current = self
            .auth
            .verified_principal_parts()
            .map(|parts| format!("person:{}", parts.0));
        if current.as_deref() != Some(project.grant.actor.as_str()) {
            return Err(not_open());
        }
        project.retire_client(client_id, &self.close_owner)?;
        self.revoke_project_leases(id);
        self.file_operations.cancel_project(id, Some(client_id));
        self.retirements.notify_one();
        Ok(())
    }

    /// Native-only: the caller derives this identifier from its trusted server session.
    pub(crate) fn retire_session_clients(&self, client_id: &str) -> Result<(), ServiceError> {
        let hash = client_id.strip_prefix("mcp:").ok_or_else(errors::invalid)?;
        if hash.len() != 64
            || !hash
                .bytes()
                .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
        {
            return Err(errors::invalid());
        }
        let projects = self
            .projects
            .lock()
            .map_err(|_| errors::unavailable())?
            .values()
            .cloned()
            .collect::<Vec<_>>();
        for project in projects {
            match project.retire_client(client_id, &self.close_owner) {
                Ok(()) => self
                    .file_operations
                    .cancel_project(&project.id, Some(client_id)),
                Err(error) if error.code == "not_found" => {}
                Err(error) => return Err(error),
            }
        }
        self.retirements.notify_one();
        Ok(())
    }
}
