use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use exec_domain::exec::digest_hex;
use exec_domain::reliability::ServiceError;
use serde::{Deserialize, Serialize};
use tokio::sync::{Notify, OwnedRwLockReadGuard, RwLock};

use crate::accounts::private_file::PrivateDirectory;

const MAX_FILE_BYTES: usize = 64;
const DISCONNECT_GRACE: Duration = Duration::from_secs(120);

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "u16", into = "u16")]
pub(crate) struct CleanupDays(u16);

impl CleanupDays {
    pub(super) fn seconds(self) -> i64 {
        i64::from(self.0) * 24 * 60 * 60
    }
}

impl TryFrom<u16> for CleanupDays {
    type Error = &'static str;

    fn try_from(days: u16) -> Result<Self, Self::Error> {
        match days {
            15 | 30 | 60 | 90 => Ok(Self(days)),
            _ => Err("worktree cleanup interval must be 15, 30, 60 or 90 days"),
        }
    }
}

impl From<CleanupDays> for u16 {
    fn from(days: CleanupDays) -> Self {
        days.0
    }
}

/// Separate from the database restore point, and scoped to the approving account.
pub(crate) struct WorktreeCleanup {
    root: PathBuf,
    mutation: Mutex<()>,
    generation: AtomicU64,
    stopping: AtomicBool,
    quiet_since: Mutex<Instant>,
    pub(super) consumers: Arc<RwLock<()>>,
    pub(super) wake: Notify,
}

impl WorktreeCleanup {
    pub(crate) fn new(root: &Path) -> Arc<Self> {
        Arc::new(Self {
            root: root.to_owned(),
            mutation: Mutex::new(()),
            generation: AtomicU64::new(0),
            stopping: AtomicBool::new(false),
            quiet_since: Mutex::new(Instant::now()),
            consumers: Arc::new(RwLock::new(())),
            wake: Notify::new(),
        })
    }

    pub(crate) fn get(&self, user: &str) -> Result<Option<CleanupDays>, ServiceError> {
        self.snapshot(user).map(|(days, _)| days)
    }

    pub(super) fn snapshot(&self, user: &str) -> Result<(Option<CleanupDays>, u64), ServiceError> {
        let _lock = self.mutation.lock().map_err(|_| unavailable())?;
        let directory = PrivateDirectory::open(&self.root).map_err(|_| unavailable())?;
        let name = preference_name(user);
        let days = match directory
            .read(&name, MAX_FILE_BYTES)
            .map_err(|_| unavailable())?
        {
            Some(bytes) => serde_json::from_slice(&bytes).map_err(|_| unavailable())?,
            None => None,
        };
        Ok((days, self.generation.load(Ordering::Acquire)))
    }

    pub(crate) fn set(
        &self,
        user: &str,
        days: Option<CleanupDays>,
    ) -> Result<Option<CleanupDays>, ServiceError> {
        let _lock = self.mutation.lock().map_err(|_| unavailable())?;
        let bytes = serde_json::to_vec(&days).map_err(|_| unavailable())?;
        let directory = PrivateDirectory::open(&self.root).map_err(|_| unavailable())?;
        // Invalidate in-flight checks even if a write is visible but its final flush fails.
        let written = directory.write(&preference_name(user), &bytes, MAX_FILE_BYTES);
        self.generation.fetch_add(1, Ordering::AcqRel);
        self.wake.notify_one();
        written.map_err(|_| unavailable())?;
        Ok(days)
    }

    pub(super) fn current(&self, generation: u64) -> bool {
        !self.is_stopping() && self.generation.load(Ordering::Acquire) == generation
    }

    pub(super) fn is_stopping(&self) -> bool {
        self.stopping.load(Ordering::Acquire)
    }

    pub(crate) fn stop(&self) {
        self.stopping.store(true, Ordering::Release);
        self.wake.notify_one();
    }

    pub(super) fn remaining_quiet_time(&self) -> Option<Duration> {
        let since = self.quiet_since.lock().ok()?;
        Some(DISCONNECT_GRACE.saturating_sub(since.elapsed()))
    }

    pub(crate) async fn open_consumer(self: &Arc<Self>) -> Arc<WorktreeConsumer> {
        let lease = self.consumers.clone().read_owned().await;
        Arc::new(WorktreeConsumer {
            lease: Some(lease),
            settings: self.clone(),
        })
    }
}

/// A connection and its request workers share one lease, including while they drain.
pub(crate) struct WorktreeConsumer {
    lease: Option<OwnedRwLockReadGuard<()>>,
    settings: Arc<WorktreeCleanup>,
}

impl Drop for WorktreeConsumer {
    fn drop(&mut self) {
        if let Ok(mut quiet_since) = self.settings.quiet_since.lock() {
            *quiet_since = Instant::now();
        }
        drop(self.lease.take());
        self.settings.wake.notify_one();
    }
}

fn preference_name(user: &str) -> String {
    format!("worktree-cleanup-{}.json", digest_hex(user.as_bytes()))
}

fn unavailable() -> ServiceError {
    ServiceError::new(
        "worktree_cleanup_unavailable",
        "Could not read or save worktree cleanup. Try again.",
        true,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cleanup_defaults_off_and_persists_only_for_the_approving_account() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().canonicalize().unwrap();
        let settings = WorktreeCleanup::new(&path);
        let (days, generation) = settings.snapshot("one").unwrap();
        assert_eq!(days, None);
        let interval = CleanupDays::try_from(60).unwrap();
        settings.set("one", Some(interval)).unwrap();
        assert!(!settings.current(generation));
        let reopened = WorktreeCleanup::new(&path);
        assert_eq!(reopened.get("one").unwrap(), Some(interval));
        assert_eq!(reopened.get("two").unwrap(), None);
        reopened.set("one", None).unwrap();
        assert_eq!(settings.get("one").unwrap(), None);
        assert!(serde_json::from_str::<CleanupDays>("20").is_err());
    }

    #[tokio::test]
    async fn cleanup_waits_until_the_connection_and_workers_release_their_lease() {
        let root = tempfile::tempdir().unwrap();
        let settings = WorktreeCleanup::new(root.path());
        let connection = settings.open_consumer().await;
        let worker = connection.clone();
        drop(connection);
        assert!(settings.consumers.try_write().is_err());
        drop(worker);
        assert!(settings.consumers.try_write().is_ok());
        assert!(settings
            .remaining_quiet_time()
            .is_some_and(|time| !time.is_zero()));
    }
}
