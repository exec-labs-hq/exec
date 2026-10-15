use std::collections::HashSet;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use super::termination::{group_is_alive, terminate_group};
use super::EXIT_POLL_INTERVAL;

/// Process-wide registry of live supervised child process groups.
///
/// [`super::run`] owns each child for the lifetime of its operation, but
/// application exit happens after async tasks stop being scheduled. This
/// registry keeps the set of live group leaders so quitting Exec can terminate
/// owned work synchronously instead of orphaning a process tree.
#[derive(Debug, Default)]
pub struct ChildProcessRegistry {
    groups: Mutex<HashSet<u32>>,
}

static GLOBAL_CHILD_PROCESSES: OnceLock<Arc<ChildProcessRegistry>> = OnceLock::new();

impl ChildProcessRegistry {
    pub fn new() -> Arc<Self> {
        Arc::new(Self::default())
    }

    /// The registry every supervised child joins unless a test injects its own.
    pub fn global() -> Arc<Self> {
        GLOBAL_CHILD_PROCESSES.get_or_init(Self::new).clone()
    }

    /// Track a long-lived supervised child that this module did not spawn.
    ///
    /// The Harness Host bridge owns its own child lifecycle, but exit teardown
    /// must still be able to kill the whole tree, so the group joins this
    /// registry. Holding the returned guard keeps the registry current.
    pub fn track_group(self: &Arc<Self>, process_id: u32) -> TrackedChildGroup {
        self.track(process_id)
    }

    fn track(self: &Arc<Self>, process_id: u32) -> TrackedChildGroup {
        match self.groups.lock() {
            Ok(mut groups) => {
                groups.insert(process_id);
            }
            Err(poisoned) => {
                poisoned.into_inner().insert(process_id);
            }
        }
        TrackedChildGroup {
            registry: self.clone(),
            process_id,
        }
    }

    fn forget(&self, process_id: u32) {
        match self.groups.lock() {
            Ok(mut groups) => {
                groups.remove(&process_id);
            }
            Err(poisoned) => {
                poisoned.into_inner().remove(&process_id);
            }
        }
    }

    #[cfg_attr(not(test), allow(dead_code))]
    pub fn live_group_count(&self) -> usize {
        self.snapshot().len()
    }

    fn snapshot(&self) -> Vec<u32> {
        match self.groups.lock() {
            Ok(groups) => groups.iter().copied().collect(),
            Err(poisoned) => poisoned.into_inner().iter().copied().collect(),
        }
    }

    /// Synchronously terminate every live supervised process group.
    ///
    /// Exit teardown must not await. This escalates TERM to bounded grace to
    /// KILL within `grace` wall-clock and returns how many groups it signalled.
    /// Reaping is left to the OS because the desktop process exits immediately.
    pub fn terminate_all(&self, grace: Duration) -> usize {
        self.terminate_all_with(grace, terminate_group, group_is_alive)
    }

    fn terminate_all_with<S, A>(&self, grace: Duration, signal: S, alive: A) -> usize
    where
        S: Fn(u32, bool),
        A: Fn(u32) -> bool,
    {
        let groups = self.snapshot();
        if groups.is_empty() {
            return 0;
        }
        for process_id in &groups {
            self.signal_if_tracked(*process_id, false, &signal);
        }
        let deadline = std::time::Instant::now() + grace;
        while std::time::Instant::now() < deadline {
            if groups.iter().all(|process_id| !alive(*process_id)) {
                return groups.len();
            }
            std::thread::sleep(EXIT_POLL_INTERVAL);
        }
        for process_id in &groups {
            if alive(*process_id) {
                self.signal_if_tracked(*process_id, true, &signal);
            }
        }
        groups.len()
    }

    fn signal_if_tracked<S>(&self, process_id: u32, force: bool, signal: &S) -> bool
    where
        S: Fn(u32, bool),
    {
        let groups = self
            .groups
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        if !groups.contains(&process_id) {
            return false;
        }
        // Untrack must take this same lock before the owner reaps its child.
        // The nonblocking signal therefore runs while numeric identity is pinned.
        signal(process_id, force);
        true
    }

    #[cfg(test)]
    pub(super) fn tracked_count(&self) -> usize {
        self.snapshot().len()
    }
}

/// Untracks its process group on drop so teardown cannot retain a stale PID.
pub struct TrackedChildGroup {
    registry: Arc<ChildProcessRegistry>,
    process_id: u32,
}

impl Drop for TrackedChildGroup {
    fn drop(&mut self) {
        self.registry.forget(self.process_id);
    }
}

#[cfg(all(test, unix))]
mod tests;
