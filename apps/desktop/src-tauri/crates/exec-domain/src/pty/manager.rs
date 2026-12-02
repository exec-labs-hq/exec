//! In-memory PTY ownership and lookup.

use super::*;
use std::sync::OnceLock;

use crate::auth_session::{AccountLease, AuthSessionPort};
use crate::memory_hint::{noop_completion_sink, MemoryCompletionSink};

pub(in crate::pty) struct PtyInstance {
    pub(in crate::pty) _tool_grant: Option<TerminalToolGrant>,
    pub(in crate::pty) writer: Arc<Mutex<Box<dyn Write + Send>>>,
    pub(in crate::pty) child: Box<dyn portable_pty::Child + Send + Sync>,
    pub(in crate::pty) master: Box<dyn portable_pty::MasterPty + Send>,
    pub(in crate::pty) owner: SubscriberId,
    pub(in crate::pty) user_id: String,
    pub(in crate::pty) thread_id: String,
    /// Where this terminal's output is ordered; `None` only for instances built by tests.
    pub(in crate::pty) output: Option<SyncSender<Output>>,
}

/// App-owned PTY instances.
pub struct PtyManager {
    tool_grants: Arc<TerminalToolGrants>,
    pub(in crate::pty) ptys: Mutex<HashMap<String, PtyInstance>>,
    memory_completion_sink: Mutex<Arc<dyn MemoryCompletionSink>>,
    home_root: Mutex<Option<PathBuf>>,
    runner_accounts: OnceLock<Arc<dyn AuthSessionPort>>,
}

impl PtyManager {
    pub fn new() -> Arc<Self> {
        Arc::new(Self {
            tool_grants: Arc::new(TerminalToolGrants::default()),
            ptys: Mutex::new(HashMap::new()),
            memory_completion_sink: Mutex::new(noop_completion_sink()),
            home_root: Mutex::new(None),
            runner_accounts: OnceLock::new(),
        })
    }

    pub fn with_home_root(home_root: PathBuf) -> Arc<Self> {
        let manager = Self::new();
        manager.set_home_root(home_root);
        manager
    }

    pub fn set_home_root(&self, home_root: PathBuf) {
        *self
            .home_root
            .lock()
            .unwrap_or_else(|error| error.into_inner()) = Some(home_root);
    }

    pub fn home_root(&self) -> Option<PathBuf> {
        self.home_root
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .clone()
    }

    pub fn bind_runner_accounts(&self, authority: Arc<dyn AuthSessionPort>) {
        let _ = self.runner_accounts.set(authority);
    }

    pub(super) fn runner_launch_lease(
        &self,
        user_id: &str,
    ) -> Result<Option<AccountLease>, ServiceError> {
        self.runner_accounts
            .get()
            .map(|authority| {
                authority
                    .require(user_id)
                    .map_err(|_| runner_launch_changed())
            })
            .transpose()
    }

    pub(super) fn validate_runner_launch(
        &self,
        lease: Option<&AccountLease>,
    ) -> Result<(), ServiceError> {
        match (self.runner_accounts.get(), lease) {
            (None, None) => Ok(()),
            (Some(authority), Some(lease)) => authority
                .validate(lease)
                .map_err(|_| runner_launch_changed()),
            _ => Err(runner_launch_changed()),
        }
    }

    pub fn tool_grants(&self) -> Arc<TerminalToolGrants> {
        self.tool_grants.clone()
    }

    pub fn set_memory_completion_sink(&self, sink: Arc<dyn MemoryCompletionSink>) {
        let mut current = self
            .memory_completion_sink
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        *current = sink;
    }

    pub(crate) fn memory_completion_sink(&self) -> Arc<dyn MemoryCompletionSink> {
        self.memory_completion_sink
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .clone()
    }

    /// Whether one PTY id names a process this manager still owns.
    ///
    /// The authority for a session lease. Asking the manager, rather than
    /// tracking releases, means a crash, an app exit, or any teardown path that
    /// forgets to release still frees the provider session it held.
    pub fn is_live(&self, id: &str) -> bool {
        match self.ptys.lock() {
            Ok(ptys) => ptys.contains_key(id),
            Err(poisoned) => poisoned.into_inner().contains_key(id),
        }
    }

    /// An unconfirmed terminal owner is still using its worktree.
    pub fn has_live_terminals(&self) -> bool {
        self.ptys
            .lock()
            .map_or(true, |instances| !instances.is_empty())
    }

    pub fn close_all(&self) {
        let retired = {
            let mut instances = self.ptys.lock().unwrap_or_else(|error| error.into_inner());
            let mut retired = Vec::new();
            let ids = instances.keys().cloned().collect::<Vec<_>>();
            for id in ids {
                if instances
                    .get_mut(&id)
                    .is_some_and(|instance| terminate_pty(instance).is_ok())
                {
                    retired.extend(instances.remove(&id));
                } else {
                    tracing::warn!(target: "pty", "shutdown retained an unconfirmed terminal owner");
                }
            }
            retired
        };
        drop(retired);
    }

    /// Capture the terminals owned at this account fence. A delayed teardown
    /// may stop those exact instances even if their public IDs have since been reused.
    pub fn prepare_account_retirement(
        self: &Arc<Self>,
        user_id: &str,
    ) -> impl FnOnce() -> bool + Send + 'static {
        let targets: Vec<_> = self
            .ptys
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .iter()
            .filter(|(_, instance)| instance.user_id == user_id)
            .map(|(id, instance)| (id.clone(), Arc::downgrade(&instance.writer)))
            .collect();
        let manager = self.clone();
        move || {
            let mut stopped = true;
            for (id, expected) in targets {
                let mut instances = manager
                    .ptys
                    .lock()
                    .unwrap_or_else(|error| error.into_inner());
                let Some(instance) = instances.get_mut(&id).filter(|instance| {
                    std::ptr::eq(expected.as_ptr(), Arc::as_ptr(&instance.writer))
                }) else {
                    continue;
                };
                if terminate_pty(instance).is_ok() {
                    instances.remove(&id);
                } else {
                    stopped = false;
                }
            }
            stopped
        }
    }

    /// Terminates an internally supervised PTY whose lifecycle is owned by a
    /// trusted domain service rather than an interactive subscriber.
    ///
    /// This intentionally emits no UI event. Worker teardown derives its
    /// terminal state from the durable supervisor, not from a renderer event.
    /// Blocking: retains native ownership until process-group termination succeeds.
    pub fn close_supervised_confirmed(&self, id: &str) -> Result<(), ServiceError> {
        let retired = {
            let mut instances = self.ptys.lock().unwrap_or_else(|error| error.into_inner());
            if let Some(instance) = instances.get_mut(id) {
                terminate_pty(instance)?;
            }
            instances.remove(id)
        };
        drop(retired); // Final resource release follows confirmed process and tool shutdown.
        Ok(())
    }

    pub fn close_supervised(&self, id: &str) {
        if let Err(error) = self.close_supervised_confirmed(id) {
            tracing::warn!(target: "pty", code = %error.code, "supervised close did not confirm termination");
        }
    }
}

pub(in crate::pty) fn ptys(
    manager: &PtyManager,
) -> Result<MutexGuard<'_, HashMap<String, PtyInstance>>, ServiceError> {
    manager.ptys.lock().map_err(|_| ServiceError::internal())
}

pub(in crate::pty) fn ensure_owner(
    instance: &PtyInstance,
    subscriber: &SubscriberId,
) -> Result<(), ServiceError> {
    if instance.owner.as_str() == "*" || instance.owner == *subscriber {
        Ok(())
    } else {
        Err(pty_error(
            "terminal_forbidden",
            "This window does not own that terminal.",
            false,
        ))
    }
}

#[cfg(test)]
pub(in crate::pty) fn matches_thread_owner(
    instance_thread_id: &str,
    instance_owner: &SubscriberId,
    instance_user_id: &str,
    thread_id: &str,
    owner: &SubscriberId,
    user_id: &str,
) -> bool {
    instance_thread_id == thread_id && instance_owner == owner && instance_user_id == user_id
}

fn runner_launch_changed() -> ServiceError {
    pty_error(
        "authentication_required",
        "The SSH runner account changed. Reconnect to continue.",
        true,
    )
}
