//! In-memory PTY ownership and lookup.

use super::*;
use crate::memory_hint::{noop_completion_sink, MemoryCompletionSink};

pub(in crate::pty) struct PtyInstance {
    pub(in crate::pty) writer: Arc<Mutex<Box<dyn Write + Send>>>,
    pub(in crate::pty) child: Box<dyn portable_pty::Child + Send + Sync>,
    pub(in crate::pty) master: Box<dyn portable_pty::MasterPty + Send>,
    pub(in crate::pty) owner: SubscriberId,
    pub(in crate::pty) user_id: String,
    pub(in crate::pty) thread_id: String,
}

/// App-owned PTY instances.
pub struct PtyManager {
    pub(in crate::pty) ptys: Mutex<HashMap<String, PtyInstance>>,
    memory_completion_sink: Mutex<Arc<dyn MemoryCompletionSink>>,
}

impl PtyManager {
    pub fn new() -> Arc<Self> {
        Arc::new(Self {
            ptys: Mutex::new(HashMap::new()),
            memory_completion_sink: Mutex::new(noop_completion_sink()),
        })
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

    pub fn close_all(&self) {
        let instances = match self.ptys.lock() {
            Ok(mut ptys) => ptys
                .drain()
                .map(|(_, instance)| instance)
                .collect::<Vec<_>>(),
            Err(error) => error
                .into_inner()
                .drain()
                .map(|(_, instance)| instance)
                .collect::<Vec<_>>(),
        };
        for mut instance in instances {
            // Exit uses the same escalation as every other close. A coding agent
            // holds a worktree, so "probably dead" is not good enough at the one
            // moment nobody is left to notice a survivor.
            let _ = terminate_pty(&mut instance);
        }
    }

    /// Terminates an internally supervised PTY whose lifecycle is owned by a
    /// trusted domain service rather than an interactive subscriber.
    ///
    /// This intentionally emits no UI event. Worker teardown derives its
    /// terminal state from the durable supervisor, not from a renderer event.
    /// Blocking: retains native ownership until process-group termination succeeds.
    pub fn close_supervised_confirmed(&self, id: &str) -> Result<(), ServiceError> {
        let mut instances = self.ptys.lock().unwrap_or_else(|error| error.into_inner());
        if let Some(instance) = instances.get_mut(id) {
            terminate_pty(instance)?;
            instances.remove(id);
        }
        Ok(())
    }

    pub fn close_supervised(&self, id: &str) {
        if let Err(error) = self.close_supervised_confirmed(id) {
            eprintln!(
                "[pty] supervised close did not confirm termination: {}",
                error.code
            );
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
