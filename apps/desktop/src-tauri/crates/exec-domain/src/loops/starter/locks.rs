use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

use crate::operation::OperationCancellation;
use crate::store::Store;

/// One Run's workspace, held by one task at a time inside this process.
///
/// A lease bounds the *right to settle* a Run in the database, but a fence in
/// SQLite cannot stop a `git worktree add` that is already running from writing
/// files. When a lease expires and another worker reclaims the Run, both would
/// otherwise be manipulating the same directory: one adding a worktree, the
/// other force-removing it.
///
/// This is the in-process half of that exclusion, and [`WorkspaceFileLock`] is
/// the half that survives this process ending. Both are needed: the mutex makes
/// a reclaiming worker *wait* for the previous task instead of failing, and the
/// file lock is the only thing that can speak for a process that is no longer
/// there to be asked.
static WORKSPACE_LOCKS: OnceLock<Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>> =
    OnceLock::new();

pub fn workspace_lock(key: &str) -> Arc<tokio::sync::Mutex<()>> {
    let locks = WORKSPACE_LOCKS.get_or_init(|| Mutex::new(HashMap::new()));
    let mut map = match locks.lock() {
        Ok(map) => map,
        // A poisoned registry still holds usable locks; the alternative is
        // refusing every Run for the life of the process.
        Err(poisoned) => poisoned.into_inner(),
    };
    // Entries are dropped when the last holder releases, below, so this map is
    // bounded by the number of Runs in flight rather than by history.
    map.entry(key.to_string())
        .or_insert_with(|| Arc::new(tokio::sync::Mutex::new(())))
        .clone()
}

pub fn release_workspace_lock(key: &str) {
    let Some(locks) = WORKSPACE_LOCKS.get() else {
        return;
    };
    let mut map = match locks.lock() {
        Ok(map) => map,
        Err(poisoned) => poisoned.into_inner(),
    };
    // Two references means this task's own handle plus the map's: nobody else
    // is waiting, so the entry can go.
    if map
        .get(key)
        .is_some_and(|lock| Arc::strong_count(lock) <= 2)
    {
        map.remove(key);
    }
}

/// Keeps a claim alive while slow work runs, and stops the moment it is dropped.
///
/// Git work is bounded at five minutes and a lease is thirty seconds, so without
/// this the claim would expire mid-clone and a second worker would start on the
/// same Run. Renewal happens in its own task because the work it protects is
/// blocking a thread of its own.
///
/// Losing the claim does more than set a flag. The guard carries the
/// cancellation every Git process this Run starts was launched with, so the
/// moment the lease is gone the process is terminated rather than left to keep
/// writing into a workspace somebody else now owns.
pub struct LeaseGuard {
    valid: Arc<AtomicBool>,
    stop: Arc<AtomicBool>,
    cancellation: OperationCancellation,
    /// Dropping this cancels every process started with `cancellation`, which
    /// is what makes "the guard went out of scope" and "stop touching the
    /// workspace" the same event.
    _cancel: tokio::sync::watch::Sender<bool>,
}

impl LeaseGuard {
    pub fn start(store: Arc<Store>, run_id: String, worker_id: String, fence: i64) -> Self {
        let valid = Arc::new(AtomicBool::new(true));
        let stop = Arc::new(AtomicBool::new(false));
        let (cancel, cancellation) = OperationCancellation::detached();
        let task_valid = valid.clone();
        let task_stop = stop.clone();
        let task_cancel = cancel.clone();
        tokio::spawn(async move {
            let interval = std::time::Duration::from_millis(
                (crate::store::loops::LEASE_MS / 3).max(1_000) as u64,
            );
            while !task_stop.load(Ordering::Relaxed) {
                tokio::time::sleep(interval).await;
                if task_stop.load(Ordering::Relaxed) {
                    break;
                }
                let renew_store = store.clone();
                let renew_run = run_id.clone();
                let renew_worker = worker_id.clone();
                let renewed = tokio::task::spawn_blocking(move || {
                    renew_store.renew_loop_job(&renew_run, &renew_worker, fence, now_ms())
                })
                .await;
                // Any answer other than "yes, still yours" means somebody else
                // owns this Run now. Stop renewing and let the worker notice.
                if !matches!(renewed, Ok(Ok(true))) {
                    task_valid.store(false, Ordering::Relaxed);
                    // Stop the filesystem, not just the bookkeeping. Whoever
                    // reclaims this Run is about to remove and recreate the
                    // same worktree.
                    let _ = task_cancel.send(true);
                    break;
                }
            }
        });
        Self {
            valid,
            stop,
            cancellation,
            _cancel: cancel,
        }
    }

    /// Does this worker still own the claim?
    pub fn holds_claim(&self) -> bool {
        self.valid.load(Ordering::Relaxed)
    }

    /// The cancellation every process this Run starts must be launched with.
    pub fn cancellation(&self) -> OperationCancellation {
        self.cancellation.clone()
    }
}

impl Drop for LeaseGuard {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
    }
}

/// One Run's workspace, held across processes for as long as a process holds it.
///
/// The in-process mutex above is empty after a crash, and a `git worktree add`
/// that was running when Exec was killed can outlive it: Git is a separate
/// process, and the operating system does not stop it because its parent died.
/// A restarted Exec would find a reservation, an empty lock registry, and a
/// directory being written by something it cannot see.
///
/// So the claim is also a lock the kernel holds: `flock` on a file beside the
/// workspace. It has the one property no bookkeeping can have - the kernel
/// releases it when the holding process ends, however it ends, with no stale
/// entry to time out and no owner to identify. A lock still held means a live
/// process is still working; the lock being free means nobody is, whatever the
/// database remembers.
///
/// Non-blocking on purpose. Refusing a Run and letting it come back later is
/// correct; queuing behind an unknown process for an unknown time is not.
pub struct WorkspaceFileLock {
    #[cfg(unix)]
    _file: std::fs::File,
    #[cfg(not(unix))]
    path: PathBuf,
}

impl WorkspaceFileLock {
    /// Take the lock, or report that somebody else has it.
    ///
    /// The lock file lives beside the workspace rather than inside it, because
    /// the workspace itself is what may be removed and recreated.
    pub fn acquire(worktree: &Path) -> Option<Self> {
        let path = lock_path(worktree)?;
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        #[cfg(unix)]
        {
            use std::os::unix::io::AsRawFd;
            let file = std::fs::OpenOptions::new()
                .create(true)
                .read(true)
                .write(true)
                .truncate(false)
                .open(&path)
                .ok()?;
            // LOCK_NB: this must answer now. A blocking wait here would hold a
            // worker against a process that may never finish.
            let taken =
                unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } == 0;
            if !taken {
                return None;
            }
            Some(Self { _file: file })
        }
        #[cfg(not(unix))]
        {
            // Windows has no advisory whole-file lock in the standard library.
            // An exclusive create is weaker - a crash leaves the marker behind -
            // so it is bounded by age rather than trusted forever.
            const STALE_AFTER: std::time::Duration = std::time::Duration::from_secs(15 * 60);
            if let Ok(metadata) = std::fs::metadata(&path) {
                let fresh = metadata
                    .modified()
                    .ok()
                    .and_then(|at| at.elapsed().ok())
                    .is_some_and(|age| age < STALE_AFTER);
                if fresh {
                    return None;
                }
                let _ = std::fs::remove_file(&path);
            }
            std::fs::OpenOptions::new()
                .create_new(true)
                .write(true)
                .open(&path)
                .ok()?;
            Some(Self { path })
        }
    }
}

#[cfg(not(unix))]
impl Drop for WorkspaceFileLock {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.path);
    }
}

/// The lock file for one workspace: a sibling, so removing and recreating the
/// workspace never removes the thing that says who owns it.
fn lock_path(worktree: &Path) -> Option<PathBuf> {
    let parent = worktree.parent()?;
    let name = worktree.file_name()?.to_string_lossy().into_owned();
    Some(parent.join(format!(".{name}.exec-lock")))
}

pub fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}
