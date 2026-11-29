//! Account-bound SSH host routing state and native auth transition eviction.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use exec_daemon::client::DaemonClient;
use exec_daemon::wire::WirePrincipal;
use exec_domain::reliability::ServiceError;
use tauri::{AppHandle, Emitter};
use tokio::sync::Semaphore;

use crate::auth::AuthService;
use crate::daemon_supervisor::DaemonSupervisor;

use super::catalog::SshHostCatalog;
use super::router_aggregate_reads::MAX_CONCURRENT_AGGREGATE_READS;
use super::router_cache::SshHostAggregateCache;
use super::router_session::{stale_connection, ConnectionStamp};
use super::types::{
    SshHostState, SshHostsChangedPayload, SshHostsSnapshot, SSH_HOSTS_CHANGED_EVENT,
};

pub(super) struct HostRuntimeSlot {
    pub(super) stamp: ConnectionStamp,
    pub(super) state: SshHostState,
    pub(super) status_message: Option<String>,
    pub(super) client: Option<Arc<DaemonClient>>,
}

pub enum LocalBackend {
    Supervisor(Arc<DaemonSupervisor>),
    #[cfg(test)]
    TestClient(Arc<DaemonClient>),
}

pub struct SshHostRouter {
    pub(super) app: Option<AppHandle>,
    pub(super) auth: Arc<AuthService>,
    pub(super) local: LocalBackend,
    pub(super) catalog: Arc<SshHostCatalog>,
    pub(super) slots: Mutex<HashMap<String, HostRuntimeSlot>>,
    pub(super) generation: AtomicU64,
    pub(super) stopped: AtomicBool,
    pub(super) cache: SshHostAggregateCache,
    pub(super) aggregate_reads: Arc<Semaphore>,
    pub(super) pty_routes: Mutex<HashMap<String, ConnectionStamp>>,
}

impl SshHostRouter {
    fn with_backend(
        app: Option<AppHandle>,
        auth: Arc<AuthService>,
        local: LocalBackend,
        catalog: Arc<SshHostCatalog>,
    ) -> Arc<Self> {
        Arc::new(Self {
            app,
            auth,
            local,
            catalog,
            slots: Mutex::new(HashMap::new()),
            generation: AtomicU64::new(1),
            stopped: AtomicBool::new(false),
            cache: SshHostAggregateCache::default(),
            aggregate_reads: Arc::new(Semaphore::new(MAX_CONCURRENT_AGGREGATE_READS)),
            pty_routes: Mutex::new(HashMap::new()),
        })
    }

    pub fn new(
        app: AppHandle,
        auth: Arc<AuthService>,
        supervisor: Arc<DaemonSupervisor>,
        catalog: Arc<SshHostCatalog>,
    ) -> Arc<Self> {
        let router = Self::with_backend(
            Some(app),
            auth.clone(),
            LocalBackend::Supervisor(supervisor),
            catalog,
        );
        let watcher = Arc::downgrade(&router);
        let mut rx = auth.subscribe_session_changes();
        tauri::async_runtime::spawn(async move {
            while rx.changed().await.is_ok() {
                let Some(router) = watcher.upgrade() else {
                    break;
                };
                router.evict_stale_accounts();
            }
        });
        router
    }

    #[cfg(test)]
    pub fn new_for_test(
        auth: Arc<AuthService>,
        catalog: Arc<SshHostCatalog>,
        local_client: Arc<DaemonClient>,
    ) -> Arc<Self> {
        Self::with_backend(None, auth, LocalBackend::TestClient(local_client), catalog)
    }

    pub fn app(&self) -> &AppHandle {
        self.app
            .as_ref()
            .expect("AppHandle available in Tauri runtime")
    }

    pub fn catalog(&self) -> &Arc<SshHostCatalog> {
        &self.catalog
    }

    pub fn require_signed_in(&self) -> Result<(String, WirePrincipal, u64), ServiceError> {
        let epoch = self.auth.transition_epoch();
        self.auth.commit_in_epoch(epoch, || {
            let Some((user_id, org_id, org_role)) = self.auth.verified_principal_parts() else {
                return Err(ServiceError::new(
                    "signed_out",
                    "Sign in to Exec to manage SSH hosts.",
                    false,
                ));
            };
            Ok((
                user_id.clone(),
                WirePrincipal {
                    user_id,
                    user: self.auth.public_user(),
                    organization_id: org_id,
                    organization_role: org_role,
                },
                epoch,
            ))
        })
    }

    #[cfg(test)]
    pub fn snapshot_for_user(&self, user_id: &str) -> Result<SshHostsSnapshot, ServiceError> {
        self.snapshot_for_epoch(user_id, self.auth.transition_epoch())
    }

    pub(super) fn snapshot_for_epoch(
        &self,
        user_id: &str,
        auth_epoch: u64,
    ) -> Result<SshHostsSnapshot, ServiceError> {
        self.commit_for_account(user_id, auth_epoch, || {
            let (revision, stored) = self.catalog.list_for_user(user_id)?;
            let slots = self.slots.lock().map_err(|_| ServiceError::internal())?;
            let hosts = stored
                .into_iter()
                .map(|h| {
                    let (state, msg) = match slots.get(&h.id) {
                        Some(slot)
                            if slot.stamp.user_id == user_id
                                && slot.stamp.auth_epoch == auth_epoch =>
                        {
                            (slot.state, slot.status_message.clone())
                        }
                        _ if h.fingerprint.is_some() => (SshHostState::Disconnected, None),
                        _ => (SshHostState::Unverified, None),
                    };
                    h.to_summary(state, msg)
                })
                .collect();
            Ok(SshHostsSnapshot { revision, hosts })
        })
    }

    pub fn disconnect_host(
        &self,
        user_id: &str,
        host_id: &str,
    ) -> Result<SshHostsSnapshot, ServiceError> {
        let auth_epoch = self.auth.transition_epoch();
        let retired = self.commit_for_account(user_id, auth_epoch, || {
            self.catalog.get_for_user(user_id, host_id)?;
            let stamp = ConnectionStamp {
                user_id: user_id.to_owned(),
                host_id: host_id.to_owned(),
                auth_epoch,
                generation: self.next_connection_generation()?,
            };
            let mut slots = self.slots.lock().map_err(|_| ServiceError::internal())?;
            if self.stopped.load(Ordering::Relaxed) {
                return Err(stale_connection());
            }
            let retired = slots.insert(
                host_id.to_owned(),
                HostRuntimeSlot {
                    stamp,
                    state: SshHostState::Disconnected,
                    status_message: None,
                    client: None,
                },
            );
            self.emit_hosts_changed(Some(host_id));
            Ok(retired)
        })?;
        close_clients(retired);
        self.snapshot_for_epoch(user_id, auth_epoch)
    }

    pub fn remove_host_cleanup(&self, user_id: &str, host_id: &str) {
        let Ok(mut slots) = self.slots.lock() else {
            return;
        };
        let retired = slots
            .get(host_id)
            .is_some_and(|slot| slot.stamp.user_id == user_id)
            .then(|| slots.remove(host_id))
            .flatten();
        self.cache.remove_host(user_id, host_id);
        if let Ok(mut ptys) = self.pty_routes.lock() {
            ptys.retain(|_, stamp| !(stamp.user_id == user_id && stamp.host_id == host_id));
        }
        drop(slots);
        close_clients(retired);
        self.emit_hosts_changed(Some(host_id));
    }

    pub fn shutdown(&self) {
        let Ok(mut slots) = self.slots.lock() else {
            return;
        };
        self.stopped.store(true, Ordering::Relaxed);
        let retired = std::mem::take(&mut *slots);
        self.cache.retain_only_account(None, 0);
        if let Ok(mut ptys) = self.pty_routes.lock() {
            ptys.clear();
        }
        drop(slots);
        close_clients(retired.into_values());
    }

    fn evict_stale_accounts(&self) {
        let auth_epoch = self.auth.transition_epoch();
        let retired = self.auth.commit_in_epoch(auth_epoch, || {
            let user = self.auth.current_user_id();
            let mut slots = self.slots.lock().map_err(|_| ServiceError::internal())?;
            let stale = |stamp: &ConnectionStamp| {
                stamp.auth_epoch != auth_epoch || Some(stamp.user_id.as_str()) != user.as_deref()
            };
            let keys: Vec<_> = slots
                .values()
                .filter(|slot| stale(&slot.stamp))
                .map(|slot| slot.stamp.host_id.clone())
                .collect();
            let retired: Vec<_> = keys.iter().filter_map(|key| slots.remove(key)).collect();
            self.cache.retain_only_account(user.as_deref(), auth_epoch);
            if let Ok(mut ptys) = self.pty_routes.lock() {
                ptys.retain(|_, stamp| !stale(stamp));
            }
            Ok(retired)
        });
        if let Ok(retired) = retired {
            close_clients(retired);
        }
    }

    pub fn emit_hosts_changed(&self, host_id: Option<&str>) {
        let Some(app) = &self.app else { return };
        let revision = self
            .auth
            .current_user_id()
            .and_then(|u| self.catalog.list_for_user(&u).ok().map(|(r, _)| r));
        let _ = app.emit(
            SSH_HOSTS_CHANGED_EVENT,
            SshHostsChangedPayload {
                revision,
                host_id: host_id.map(str::to_owned),
            },
        );
    }
}

fn close_clients(retired: impl IntoIterator<Item = HostRuntimeSlot>) {
    for client in retired.into_iter().filter_map(|slot| slot.client) {
        client.close();
    }
}
