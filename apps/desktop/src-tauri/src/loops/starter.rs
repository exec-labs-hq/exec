//! The starter: everything one Run does in this release.
//!
//! It prepares an isolated workspace, writes the report that explains it, and
//! records the Run as ready. It launches no coding agent, changes no code,
//! creates no pull request, and verifies nothing, and there is a test below that
//! enumerates the processes it may start so that boundary cannot erode quietly.
//!
//! Everything here is idempotent under the Run id. The workspace reservation is
//! committed before any Git work, so a retry after a crash finds the identity it
//! was using instead of guessing from a directory name. That is why this module
//! needs no process-identity protocol: there is no long-lived process to fence,
//! and repeating the work is safe.

use std::collections::HashMap;
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

use tauri::AppHandle;

use crate::loops::report;
use crate::operation::policy;
use crate::operation::process::{self, ProcessSpec};
use crate::operation::OperationCancellation;
use crate::store::loops::{ClaimedJob, RunStatus};
use crate::store::{Store, Thread, ThreadKind};
use crate::workspace_paths;

/// How a Run's preparation ended.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Settlement {
    /// The workspace and report exist and the Run is ready to look at.
    Ready,
    /// Something transient failed. The Run goes back to the queue with backoff.
    Requeue(&'static str),
    /// A person has to do something before this can work.
    Blocked(&'static str),
}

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

fn workspace_lock(key: &str) -> Arc<tokio::sync::Mutex<()>> {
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

fn release_workspace_lock(key: &str) {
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
struct LeaseGuard {
    valid: Arc<AtomicBool>,
    stop: Arc<AtomicBool>,
    cancellation: OperationCancellation,
    /// Dropping this cancels every process started with `cancellation`, which
    /// is what makes "the guard went out of scope" and "stop touching the
    /// workspace" the same event.
    _cancel: tokio::sync::watch::Sender<bool>,
}

impl LeaseGuard {
    fn start(store: Arc<Store>, run_id: String, worker_id: String, fence: i64) -> Self {
        let valid = Arc::new(AtomicBool::new(true));
        let stop = Arc::new(AtomicBool::new(false));
        let (cancel, cancellation) = OperationCancellation::detached();
        let task_valid = valid.clone();
        let task_stop = stop.clone();
        let task_cancel = cancel.clone();
        tauri::async_runtime::spawn(async move {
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
                let renewed = tauri::async_runtime::spawn_blocking(move || {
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
    fn holds_claim(&self) -> bool {
        self.valid.load(Ordering::Relaxed)
    }

    /// The cancellation every process this Run starts must be launched with.
    fn cancellation(&self) -> OperationCancellation {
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
struct WorkspaceFileLock {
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
    fn acquire(worktree: &Path) -> Option<Self> {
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

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

/// Prepare one Run.
///
/// Runs off the UI thread. Every database call is a short transaction and every
/// filesystem or Git step happens between them, never inside one.
pub(crate) async fn prepare(
    app: AppHandle,
    store: Arc<Store>,
    user_id: String,
    job: ClaimedJob,
) -> Settlement {
    // One holder per workspace, for as long as this task might touch it. A
    // reclaiming worker therefore waits for the previous one to finish rather
    // than racing it through `git worktree remove`. The workspace belongs to
    // the Loop, so this also serializes two Runs of the same Loop.
    let lock_key = crate::store::loops::loop_workspace_thread_id(&job.run.loop_id);
    let lock = workspace_lock(&lock_key);
    let _held = lock.lock().await;
    let settlement = prepare_holding_workspace(app, store, user_id, job).await;
    drop(_held);
    release_workspace_lock(&lock_key);
    settlement
}

async fn prepare_holding_workspace(
    app: AppHandle,
    store: Arc<Store>,
    user_id: String,
    job: ClaimedJob,
) -> Settlement {
    let guard = LeaseGuard::start(
        store.clone(),
        job.run.id.clone(),
        job.worker_id.clone(),
        job.fence,
    );

    let Ok(visible) = workspace_paths::visible_roots(&app) else {
        return Settlement::Blocked("storage_folder_unavailable");
    };

    let lookup_store = store.clone();
    let lookup_user = user_id.clone();
    let project_id = job.run.project_id.clone();
    let project = match tauri::async_runtime::spawn_blocking(move || {
        lookup_store.repository(&lookup_user, &project_id)
    })
    .await
    {
        Ok(Ok(Some(project))) => project,
        // The Project was removed while this Run waited. A person has to point
        // Exec at it again; retrying cannot help.
        Ok(Ok(None)) => return Settlement::Blocked("project_unavailable"),
        _ => return Settlement::Requeue("project_lookup_failed"),
    };

    // The reservation is written before any Git work so a retry recovers the
    // same identity instead of inferring ownership from a directory that
    // happens to exist. The identity belongs to the Loop, not to this Run: its
    // Runs are sequential by construction, so they share one workspace and
    // everything in it that Git does not track.
    let proposed_thread = crate::store::loops::loop_workspace_thread_id(&job.run.loop_id);
    let reserve_store = store.clone();
    let reserve_loop = job.run.loop_id.clone();
    let reserve_run = job.run.id.clone();
    let reserve_thread = proposed_thread.clone();
    // Both layers of this result matter. The outer one is whether the blocking
    // task ran; the inner one is whether the database accepted the reservation.
    // Treating a refused write as success would create a worktree that nothing
    // durable claims ownership of.
    let Ok(Ok(identity)) = tauri::async_runtime::spawn_blocking(move || {
        reserve_store.reserve_loop_workspace(
            &reserve_loop,
            &reserve_run,
            &reserve_thread,
            &reserve_thread,
            job.fence,
            now_ms(),
        )
    })
    .await
    else {
        return Settlement::Requeue("workspace_reservation_failed");
    };
    let thread_id = identity.thread_id;
    let branch = identity.branch_name;

    if !guard.holds_claim() {
        return Settlement::Requeue("claim_lost");
    }

    let worktree_path = workspace_paths::allocate_worktree_path(&visible, &project, &thread_id);
    let repository_path = PathBuf::from(&project.path);

    // Nothing below this line may touch the workspace without holding the
    // lock, and the lock is held until this task returns. It is what makes the
    // exclusion survive a crash: a Git process left running by a killed Exec
    // still holds it, so the restarted Exec waits instead of removing the
    // directory out from under it.
    let Some(_workspace) = WorkspaceFileLock::acquire(&worktree_path) else {
        return Settlement::Requeue("workspace_busy");
    };

    let existing_store = store.clone();
    let existing_user = user_id.clone();
    let existing_thread = thread_id.clone();
    let recorded = matches!(
        tauri::async_runtime::spawn_blocking(move || {
            existing_store.thread(&existing_user, &existing_thread)
        })
        .await,
        Ok(Ok(Some(_)))
    );
    // A recorded Thread is a claim, not a workspace. The directory can have
    // been deleted, emptied, or replaced since it was written, and skipping
    // provisioning on the strength of the row alone is how a Run reports
    // "workspace ready" over an ordinary folder that no Git command recognizes.
    let reusable = recorded
        && worktree_is_usable(
            &repository_path,
            &worktree_path,
            &branch,
            &guard.cancellation(),
        )
        .await;

    if reusable {
        match refresh_workspace(
            &repository_path,
            &worktree_path,
            &branch,
            &project.base_branch,
            &guard.cancellation(),
        )
        .await
        {
            Ok(()) => {}
            Err(settlement) => return settlement,
        }
    } else {
        // A fresh checkout is the one moment disk is actually consumed, so it
        // is the one moment worth asking whether there is any.
        if let Err(settlement) = disk_allows_a_workspace(&worktree_path) {
            return settlement;
        }
        match provision_worktree(
            &repository_path,
            &worktree_path,
            &branch,
            &project.base_branch,
            &guard.cancellation(),
        )
        .await
        {
            Ok(()) => {}
            Err(settlement) => return settlement,
        }
        // Free on a filesystem that can share blocks, and the difference
        // between a workspace something can work in and one that has to
        // rebuild a gigabyte of dependencies first.
        seed_dependency_caches(&repository_path, &worktree_path, &guard.cancellation()).await;
        let now = chrono::Utc::now().timestamp();
        let thread = Thread {
            id: thread_id.clone(),
            repository_id: Some(project.id.clone()),
            kind: ThreadKind::Repository,
            title: job.run.name.clone(),
            branch: branch.clone(),
            worktree_path: worktree_path.to_string_lossy().into_owned(),
            last_active: now,
            pinned: false,
            created_at: now,
            updated_at: now,
            state: "active".into(),
            archive_commit: None,
            archived_at: None,
        };
        let insert_store = store.clone();
        let insert_user = user_id.clone();
        let insert_existing = recorded;
        if !matches!(
            tauri::async_runtime::spawn_blocking(move || {
                if insert_existing {
                    // The row survived a workspace that did not. Re-point it at
                    // what was just created rather than leaving a claim on a
                    // directory that no longer exists.
                    insert_store.upsert_thread(&insert_user, &thread)
                } else {
                    insert_store.insert_thread(&insert_user, &thread)
                }
            })
            .await,
            Ok(Ok(()))
        ) {
            return Settlement::Requeue("workspace_record_failed");
        }
    }

    if !guard.holds_claim() {
        return Settlement::Requeue("claim_lost");
    }

    let relative = report::relative_path(&job.run.loop_id, &job.run.id);
    let body = report::render(&report::ReportSubject {
        loop_id: &job.run.loop_id,
        run_id: &job.run.id,
        loop_name: &job.run.name,
        objective: &job.objective,
        trigger: trigger_label(&job),
        // Fixed on the Run row before any filesystem work, so a retry writes the
        // same bytes rather than a report that drifts every attempt.
        started_at_ms: job.report_timestamp_ms,
        max_run_seconds: job.run.max_run_seconds,
    });
    // Into the Run's own worktree, where it will be committed and where a later
    // Run of this Loop, or a coding agent working in the repository, will find
    // it beside the rest of `.exec`.
    let mut record = match report::write(&worktree_path, &relative, &body) {
        Ok(record) => record,
        Err(error) if error.kind() == std::io::ErrorKind::PermissionDenied => {
            return Settlement::Blocked("filesystem_permission_required")
        }
        Err(_) => return Settlement::Requeue("report_write_failed"),
    };

    // Committing the report on the Run's own branch is what makes it outlive
    // the directory it was written in. Until it is committed, reclaiming the
    // workspace would destroy the only copy, which is why nothing may reclaim
    // an uncommitted one. Nothing is pushed and no other branch is touched:
    // this is a local commit on a branch created for this Run.
    //
    // Failure is not a failed Run. The report exists on disk either way, and
    // the absent commit is recorded rather than pretended: the reader falls
    // back to the file, and the reaper leaves the workspace alone.
    record.commit_sha = commit_report(&worktree_path, &relative, &job, &guard.cancellation()).await;

    let settle_store = store.clone();
    let settle_user = user_id.clone();
    let settle_run = job.run.id.clone();
    let settle_worker = job.worker_id.clone();
    match tauri::async_runtime::spawn_blocking(move || {
        settle_store.settle_loop_run_ready(
            &settle_user,
            &settle_run,
            &settle_worker,
            job.fence,
            &record,
            now_ms(),
        )
    })
    .await
    {
        // False means the claim moved on while this worker was finishing. The
        // work it did is still valid and idempotent; the new owner will find it.
        Ok(Ok(true)) => Settlement::Ready,
        Ok(Ok(false)) => Settlement::Requeue("claim_lost"),
        _ => Settlement::Requeue("settlement_failed"),
    }
}

/// Where a Run's report commit is pinned so it outlives everything else.
///
/// Not a branch. A branch per Run would accumulate in the person's branch list
/// forever and would be offered by every tool that lists branches, and deleting
/// the branch when the workspace is reclaimed would leave the report commit
/// unreachable and eventually collected. A ref outside `refs/heads` is invisible
/// to `git branch`, is never pushed by default, and keeps the commit reachable
/// for as long as the ref exists - which is exactly the report's lifetime.
pub(crate) fn report_ref(run_id: &str) -> String {
    format!("{PIN_NAMESPACE}/{}", safe_ref_component(run_id))
}

/// Where every report pin lives, so the reaper can enumerate them without
/// guessing at the shape of the name.
pub(crate) const PIN_NAMESPACE: &str = "refs/exec/loop-reports";

/// Reduce an id to something that cannot be read as a ref path or an option.
fn safe_ref_component(value: &str) -> String {
    let cleaned: String = value
        .chars()
        .map(|character| {
            if character.is_ascii_alphanumeric() || character == '-' || character == '_' {
                character
            } else {
                '-'
            }
        })
        .collect();
    if cleaned.is_empty() {
        "run".to_string()
    } else {
        cleaned
    }
}

/// Commit one Run's report and pin it, returning the commit that holds it.
///
/// Only the report path is staged, so nothing else the repository happens to
/// contain is swept into the commit. Hooks are skipped: a background Run must
/// not execute repository-owned scripts or stall on one waiting for input.
///
/// Idempotent, because this runs after a settlement that can fail. A retry finds
/// the report already committed and byte-identical, so there is nothing to
/// commit; taking that as "no commit" would forget a perfectly good one and
/// leave the workspace unreclaimable forever. The commit that last touched the
/// report path is therefore looked up rather than assumed, and the answer is the
/// same on the first attempt and the fifth.
async fn commit_report(
    worktree: &Path,
    relative: &str,
    job: &ClaimedJob,
    cancellation: &OperationCancellation,
) -> Option<String> {
    let message = format!("Exec Loop Run report ({})", job.run.id);
    let staged = git(
        worktree,
        vec!["add".into(), "--".into(), relative.into()],
        cancellation,
    )
    .await
    .is_ok();
    if !staged {
        return None;
    }
    // Nothing staged means the report is already committed exactly as it is
    // now. `commit` would exit non-zero on that, which is not a failure.
    let already_committed = git(
        worktree,
        vec![
            "diff".into(),
            "--cached".into(),
            "--quiet".into(),
            "--".into(),
            relative.into(),
        ],
        cancellation,
    )
    .await
    .is_ok();
    if !already_committed {
        git(
            worktree,
            vec![
                "-c".into(),
                "user.name=Exec".into(),
                "-c".into(),
                "user.email=exec@localhost".into(),
                "-c".into(),
                "commit.gpgsign=false".into(),
                "commit".into(),
                "--no-verify".into(),
                "--only".into(),
                "--message".into(),
                message.into(),
                "--".into(),
                relative.into(),
            ],
            cancellation,
        )
        .await
        .ok()?;
    }
    // The commit that carries the report, asked of Git rather than assumed to
    // be HEAD. On a retry HEAD may have moved on; the report's own commit has
    // not.
    let sha = git_stdout(
        worktree,
        ["log", "--max-count=1", "--format=%H", "--", relative],
        cancellation,
    )
    .await
    .ok()
    .map(|sha| sha.trim().to_string())
    .filter(|sha| sha.len() == 40 && sha.chars().all(|c| c.is_ascii_hexdigit()))?;

    // Pin it. From here the report survives the branch, the worktree, and any
    // pruning Git would otherwise be entitled to do.
    git(
        worktree,
        vec![
            "update-ref".into(),
            report_ref(&job.run.id).into(),
            sha.clone().into(),
        ],
        cancellation,
    )
    .await
    .ok()?;
    Some(sha)
}

/// Hand a Loop's existing workspace to the next Run of that Loop.
///
/// This is the whole reason a workspace belongs to a Loop rather than to a Run.
/// A checkout is cheap; what a checkout does not contain is not. `node_modules`,
/// `target`, and `.venv` are ignored by Git, so a fresh worktree has none of
/// them and whatever works there rebuilds them from nothing - every Run,
/// forever. Reusing the directory keeps them, and keeps the disk at one
/// checkout per Loop instead of one per Run.
///
/// Reuse means overwriting the previous Run's tracked files, so it is allowed
/// only when there is demonstrably nothing to lose. Two questions, both asked
/// of Git rather than assumed:
///
/// - Is anything uncommitted here? Modified, staged, or untracked all count.
///   Only Exec's own report area is excused, because that is Exec's to
///   overwrite and a report that failed to commit is left exactly where it is.
/// - Does the branch hold anything but report commits? If a coding agent
///   committed work here, resetting would make those commits unreachable.
///
/// Either answer sends the Run to a person instead. Ignored files are
/// deliberately not consulted: they are the caches this exists to preserve.
async fn refresh_workspace(
    repository: &Path,
    worktree: &Path,
    branch: &str,
    base_branch: &str,
    cancellation: &OperationCancellation,
) -> Result<(), Settlement> {
    let Ok(status) = git_stdout(worktree, ["status", "--porcelain"], cancellation).await else {
        return Err(Settlement::Requeue("workspace_status_failed"));
    };
    if status.lines().any(|line| !is_exec_report_entry(line)) {
        return Err(Settlement::Blocked("workspace_has_unsaved_work"));
    }
    match inspect_branch(repository, branch, base_branch, cancellation).await {
        BranchState::Absent | BranchState::OnlyReports => {}
        BranchState::HoldsWork => return Err(Settlement::Blocked("workspace_has_unsaved_work")),
        BranchState::Unknown => return Err(Settlement::Requeue("workspace_status_failed")),
    }
    // Back to the Project's base branch, which is where every Run starts. The
    // ignored caches are untouched by this: `reset` speaks only about tracked
    // content, which is precisely the asymmetry that makes reuse worth doing.
    match git(
        worktree,
        vec!["reset".into(), "--hard".into(), base_branch.into()],
        cancellation,
    )
    .await
    {
        Ok(()) => Ok(()),
        Err(GitFailure::Missing) => Err(Settlement::Blocked("project_unavailable")),
        Err(GitFailure::Denied) => Err(Settlement::Blocked("filesystem_permission_required")),
        Err(GitFailure::Other) => Err(Settlement::Requeue("workspace_reset_failed")),
    }
}

/// Is this `git status --porcelain` line about a file Exec itself wrote?
///
/// Conservative by construction: anything this cannot confidently attribute to
/// Exec's report area is treated as the person's, and the person's work is
/// never overwritten. A path this misreads costs a Run that waits for a look,
/// not a file.
fn is_exec_report_entry(line: &str) -> bool {
    if line.len() < 4 {
        return false;
    }
    let mut paths = line[3..].split(" -> ");
    // A rename names two paths and both have to be Exec's.
    paths.all(|path| {
        path.trim()
            .trim_start_matches('"')
            .starts_with(report::EXEC_REPORT_PREFIX)
    })
}

/// What a Loop's branch is carrying, which decides whether Exec may move it.
///
/// Resetting a branch makes every commit it moves off unreachable. Report
/// commits survive that because they are pinned outside `refs/heads`; anything
/// else a Run committed here would not, so its presence means this branch is
/// not Exec's to move and the Run belongs with a person instead.
#[derive(Debug, PartialEq, Eq)]
enum BranchState {
    /// No such branch. Nothing to lose.
    Absent,
    /// Only commits Exec made and pinned. Safe to reset.
    OnlyReports,
    /// Commits nothing else references. Never reset.
    HoldsWork,
    /// Git could not say. Not an answer, and not a licence to guess.
    Unknown,
}

async fn inspect_branch(
    repository: &Path,
    branch: &str,
    base_branch: &str,
    cancellation: &OperationCancellation,
) -> BranchState {
    // A bound, not a policy: a healthy workspace branch is one report commit
    // ahead of the base branch, so a long list is already the answer.
    const INSPECTED: usize = 16;
    let reference = format!("refs/heads/{branch}");
    if git_stdout(
        repository,
        ["rev-parse", "--verify", "--quiet", &reference],
        cancellation,
    )
    .await
    .map(|tip| tip.trim().is_empty())
    .unwrap_or(true)
    {
        return BranchState::Absent;
    }
    let Ok(ahead) = git_stdout(
        repository,
        [
            "rev-list",
            &format!("--max-count={}", INSPECTED + 1),
            &format!("{base_branch}..{reference}"),
        ],
        cancellation,
    )
    .await
    else {
        return BranchState::Unknown;
    };
    let commits: Vec<&str> = ahead
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .collect();
    if commits.is_empty() {
        return BranchState::OnlyReports;
    }
    if commits.len() > INSPECTED {
        return BranchState::HoldsWork;
    }
    let Ok(pinned) = git_stdout(
        repository,
        ["for-each-ref", "--format=%(objectname)", PIN_NAMESPACE],
        cancellation,
    )
    .await
    else {
        return BranchState::Unknown;
    };
    let pinned: Vec<&str> = pinned.lines().map(str::trim).collect();
    if commits.iter().all(|commit| pinned.contains(commit)) {
        BranchState::OnlyReports
    } else {
        BranchState::HoldsWork
    }
}

/// Free space below which a new workspace is not started.
///
/// A checkout plus whatever is built in it is the largest thing Exec puts on
/// somebody's disk, and filling a disk breaks far more than Exec. Two gigabytes
/// is not a promise that the workspace will fit; it is the point at which
/// guessing stops being reasonable and a person should be told.
const MINIMUM_FREE_BYTES: u64 = 2 * 1024 * 1024 * 1024;

/// Is there enough disk to responsibly start a new workspace?
///
/// The nearest existing ancestor is measured, because the workspace directory
/// does not exist yet and a filesystem is only answerable about paths that do.
/// A question that cannot be answered is not a refusal: unknown free space is
/// not the same as no free space, and blocking Runs on a failed `statvfs` would
/// be a fault of its own.
fn disk_allows_a_workspace(worktree: &Path) -> Result<(), Settlement> {
    let mut probe = worktree.parent();
    while let Some(path) = probe {
        if path.exists() {
            break;
        }
        probe = path.parent();
    }
    let Some(path) = probe else {
        return Ok(());
    };
    match crate::store::migrations::available_space(path) {
        Ok(free) if free < MINIMUM_FREE_BYTES => {
            Err(Settlement::Blocked("insufficient_disk_space"))
        }
        _ => Ok(()),
    }
}

/// Dependency directories worth carrying into a new workspace.
///
/// Top level only, and only these names. Walking a repository looking for
/// caches is unbounded work on somebody's disk, and a guess about what is
/// reproducible is a guess about what is safe to lose.
const DEPENDENCY_CACHES: [&str; 7] = [
    "node_modules",
    ".venv",
    "venv",
    "target",
    "vendor",
    "Pods",
    ".gradle",
];

/// Give a new workspace the dependency caches the main checkout already has,
/// for free.
///
/// A copy-on-write clone shares the blocks until something writes to them, so a
/// gigabyte of `node_modules` costs kilobytes of metadata and arrives instantly.
/// That is the difference between a workspace something can work in and one that
/// spends its first minutes rebuilding what already exists next door.
///
/// Deliberately clone-or-nothing. `cp -c` and `--reflink=always` fail rather
/// than fall back to a real copy, so on a filesystem that cannot share blocks
/// this does nothing at all instead of quietly duplicating a gigabyte per Run -
/// which is the exact cost this whole ownership change exists to remove.
///
/// Every step is best effort. A Run whose workspace has no warm cache is a
/// slower Run, not a failed one.
async fn seed_dependency_caches(
    repository: &Path,
    worktree: &Path,
    cancellation: &OperationCancellation,
) {
    for name in DEPENDENCY_CACHES {
        let source = repository.join(name);
        let destination = worktree.join(name);
        if !source.is_dir() || destination.exists() {
            continue;
        }
        // Asked of Git, not assumed from the name: a repository that tracks a
        // `vendor` directory has already been given it by the checkout, and
        // cloning over tracked content would be a change nobody made.
        if git(
            repository,
            vec!["check-ignore".into(), "--quiet".into(), name.into()],
            cancellation,
        )
        .await
        .is_err()
        {
            continue;
        }
        let _ = clone_directory(&source, &destination, cancellation).await;
    }
}

#[cfg(target_os = "macos")]
fn clone_arguments(source: &Path, destination: &Path) -> Vec<OsString> {
    vec![
        "-Rc".into(),
        source.as_os_str().to_owned(),
        destination.as_os_str().to_owned(),
    ]
}

#[cfg(all(unix, not(target_os = "macos")))]
fn clone_arguments(source: &Path, destination: &Path) -> Vec<OsString> {
    vec![
        "-R".into(),
        "--reflink=always".into(),
        source.as_os_str().to_owned(),
        destination.as_os_str().to_owned(),
    ]
}

#[cfg(unix)]
async fn clone_directory(
    source: &Path,
    destination: &Path,
    cancellation: &OperationCancellation,
) -> Result<(), ()> {
    let output = process::run(
        ProcessSpec::new("cp", policy::WORKTREE).args(clone_arguments(source, destination)),
        Some(cancellation.clone()),
    )
    .await
    .map_err(|_| ())?;
    if output.exit_code == Some(0) {
        Ok(())
    } else {
        // A partial clone is worse than none: it looks like a cache and is not
        // one. Nothing here was tracked, so removing it loses nothing.
        let _ = tokio::fs::remove_dir_all(destination).await;
        Err(())
    }
}

/// Windows has block sharing on ReFS and not on NTFS, and no `cp` to ask for
/// it. Doing nothing is the correct behavior for a platform that cannot promise
/// the copy is free.
#[cfg(not(unix))]
async fn clone_directory(
    _source: &Path,
    _destination: &Path,
    _cancellation: &OperationCancellation,
) -> Result<(), ()> {
    Err(())
}

/// Create the Loop's worktree, repairing a previous interrupted attempt.
///
/// Recovery is expressed in Git's own terms against a path derived from the
/// Loop, which is deterministic and testable.
///
/// Nothing here uses force. A workspace now outlives the Run that created it,
/// so a directory in the way is at least as likely to be a workspace somebody
/// has been working in as it is debris from a crash - and `git worktree remove`
/// already knows the difference. When Git refuses, the answer is a person, not
/// a bigger hammer.
async fn provision_worktree(
    repository: &Path,
    worktree: &Path,
    branch: &str,
    base_branch: &str,
    cancellation: &OperationCancellation,
) -> Result<(), Settlement> {
    if let Some(parent) = worktree.parent() {
        if tokio::fs::create_dir_all(parent).await.is_err() {
            return Err(Settlement::Blocked("filesystem_permission_required"));
        }
    }
    if worktree.exists() {
        // Clears registrations whose directory is already gone, which is what a
        // crash between `worktree add` and its bookkeeping leaves.
        let _ = git(
            repository,
            vec!["worktree".into(), "prune".into()],
            cancellation,
        )
        .await;
        let released = git(
            repository,
            vec![
                "worktree".into(),
                "remove".into(),
                worktree.as_os_str().to_owned(),
            ],
            cancellation,
        )
        .await
        .is_ok();
        if !released {
            if is_empty_directory(worktree) {
                // An empty directory is what `worktree add` leaves when it is
                // interrupted before it writes anything. It holds nothing.
                if tokio::fs::remove_dir_all(worktree).await.is_err() {
                    return Err(Settlement::Blocked("workspace_repair_required"));
                }
            } else if worktree.join(".git").exists() {
                // A live worktree Git would not give up: something in it is
                // uncommitted. That is somebody's, not Exec's.
                return Err(Settlement::Blocked("workspace_has_unsaved_work"));
            } else {
                // Not a worktree and not empty. Exec cannot say what is in it,
                // so it does not get to delete it.
                return Err(Settlement::Blocked("workspace_repair_required"));
            }
        }
    }
    // The branch outlives the directory, so creating it is no longer a given.
    // Whether it may be reset is the same question `refresh` asks, answered the
    // same way.
    let create = match inspect_branch(repository, branch, base_branch, cancellation).await {
        BranchState::Absent => "-b",
        // Reset onto the base branch. Only report commits are being moved off,
        // and they are pinned where a branch cannot lose them.
        BranchState::OnlyReports => "-B",
        BranchState::HoldsWork => return Err(Settlement::Blocked("workspace_has_unsaved_work")),
        BranchState::Unknown => return Err(Settlement::Requeue("workspace_status_failed")),
    };
    match git(
        repository,
        vec![
            "worktree".into(),
            "add".into(),
            create.into(),
            branch.into(),
            worktree.as_os_str().to_owned(),
            base_branch.into(),
        ],
        cancellation,
    )
    .await
    {
        Ok(()) => Ok(()),
        Err(GitFailure::Missing) => Err(Settlement::Blocked("project_unavailable")),
        Err(GitFailure::Denied) => Err(Settlement::Blocked("filesystem_permission_required")),
        Err(GitFailure::Other) => Err(Settlement::Requeue("workspace_creation_failed")),
    }
}

/// Does this directory hold nothing at all?
///
/// A directory Exec cannot read is not empty as far as this is concerned: the
/// answer that leads to deleting something has to be the one that is certain.
fn is_empty_directory(path: &Path) -> bool {
    std::fs::read_dir(path)
        .map(|mut entries| entries.next().is_none())
        .unwrap_or(false)
}

/// Is the recorded workspace still a Git worktree of this repository, on this
/// Run's branch?
///
/// Three separate facts, because a directory can satisfy any two of them and
/// still be wrong: it has to be a worktree at all, its top level has to be this
/// path rather than a parent it happens to sit inside, and its shared object
/// store has to be this repository's. A plain folder left behind by a partial
/// cleanup answers no to all three, which is the case that matters: without
/// this check the report is written into it and the Run reports a workspace
/// that Git does not know about.
async fn worktree_is_usable(
    repository: &Path,
    worktree: &Path,
    branch: &str,
    cancellation: &OperationCancellation,
) -> bool {
    if !worktree.join(".git").exists() {
        return false;
    }
    let Ok(top_level) = git_stdout(worktree, ["rev-parse", "--show-toplevel"], cancellation).await
    else {
        return false;
    };
    if !same_path(Path::new(top_level.trim()), worktree) {
        return false;
    }
    let Ok(head) = git_stdout(
        worktree,
        ["symbolic-ref", "--quiet", "--short", "HEAD"],
        cancellation,
    )
    .await
    else {
        return false;
    };
    if head.trim() != branch {
        return false;
    }
    let (Ok(here), Ok(expected)) = (
        common_git_dir(worktree, cancellation).await,
        common_git_dir(repository, cancellation).await,
    ) else {
        return false;
    };
    same_path(&here, &expected)
}

/// The shared object store behind a working directory, as an absolute path.
///
/// `--git-common-dir` answers relative to the directory it was asked in on some
/// Git versions and absolutely on others, so the answer is resolved against
/// that directory rather than assumed.
async fn common_git_dir(
    directory: &Path,
    cancellation: &OperationCancellation,
) -> Result<PathBuf, GitFailure> {
    let reported = git_stdout(directory, ["rev-parse", "--git-common-dir"], cancellation).await?;
    let reported = PathBuf::from(reported.trim());
    Ok(if reported.is_absolute() {
        reported
    } else {
        directory.join(reported)
    })
}

/// Compare two paths by what the filesystem says they are, falling back to the
/// literal comparison when either cannot be resolved.
fn same_path(left: &Path, right: &Path) -> bool {
    match (left.canonicalize(), right.canonicalize()) {
        (Ok(left), Ok(right)) => left == right,
        _ => left == right,
    }
}

#[derive(Debug)]
enum GitFailure {
    /// The repository is not where Exec last saw it.
    Missing,
    Denied,
    Other,
}

/// Run one bounded Git command.
///
/// This is the only external process this module starts, and it is always `git`.
/// Prompts are disabled: a background Run must never block on a credential
/// prompt nobody is present to answer.
async fn git(
    repository: &Path,
    args: Vec<OsString>,
    cancellation: &OperationCancellation,
) -> Result<(), GitFailure> {
    git_stdout_raw(repository, args, policy::WORKTREE, cancellation)
        .await
        .map(|_| ())
}

/// One bounded, read-only Git question, and its answer.
async fn git_stdout<const N: usize>(
    directory: &Path,
    args: [&str; N],
    cancellation: &OperationCancellation,
) -> Result<String, GitFailure> {
    git_stdout_raw(
        directory,
        args.iter().map(OsString::from).collect(),
        // Asking Git what a directory is takes milliseconds. A long budget here
        // would turn an unreadable disk into a five-minute stall inside a Run.
        policy::FINITE_GIT,
        cancellation,
    )
    .await
}

async fn git_stdout_raw(
    repository: &Path,
    args: Vec<OsString>,
    policy: crate::operation::policy::OperationPolicy,
    cancellation: &OperationCancellation,
) -> Result<String, GitFailure> {
    if !repository.exists() {
        return Err(GitFailure::Missing);
    }
    let mut all = vec![OsString::from("-C"), repository.as_os_str().to_owned()];
    all.extend(args);
    // The cancellation belongs to the lease. When the lease is lost the process
    // is terminated, so a worker that no longer owns this Run stops writing to
    // its workspace instead of racing whoever reclaimed it.
    let output = process::run(
        ProcessSpec::new("git", policy)
            .args(all)
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("GCM_INTERACTIVE", "Never")
            .env("GIT_SSH_COMMAND", "ssh -o BatchMode=yes"),
        Some(cancellation.clone()),
    )
    .await
    .map_err(|_| GitFailure::Other)?;
    if output.exit_code == Some(0) {
        return Ok(output.stdout);
    }
    let text = format!("{} {}", output.stdout, output.stderr).to_lowercase();
    if text.contains("permission denied") || text.contains("read-only file system") {
        return Err(GitFailure::Denied);
    }
    Err(GitFailure::Other)
}

fn trigger_label(job: &ClaimedJob) -> &'static str {
    use crate::store::loops::TriggerKind;
    match job.run.trigger_kind {
        TriggerKind::GoalInitial => "Goal",
        TriggerKind::Schedule => "Schedule",
        TriggerKind::RunNow => "Run now",
    }
}

/// Apply a settlement that is not `Ready`. `Ready` settles inside `prepare`,
/// where the report record it produced is still in hand.
/// Record how a preparation ended, and report whether the record landed.
///
/// The return value is the point. Every branch here is a database write that
/// can fail, and swallowing that failure left a Run claimed by a worker that
/// has finished, with the pass that owns it reporting success - the one shape
/// of failure the diagnostics existed to catch.
///
/// A write that succeeds and changes nothing is not a failure: it means the
/// claim moved on while this worker was finishing, and the Run now belongs to
/// whoever holds it. Only a write that could not happen is reported here.
pub(crate) fn record_settlement(
    store: &Store,
    user_id: &str,
    job: &ClaimedJob,
    settlement: &Settlement,
) -> Result<(), &'static str> {
    let now = now_ms();
    let outcome = match settlement {
        Settlement::Ready => return Ok(()),
        Settlement::Requeue(reason) if job.attempt >= crate::store::loops::MAX_JOB_ATTEMPTS => {
            // Out of attempts. A Run that quietly retried forever would look
            // permanently busy while holding a place nothing is using.
            return store
                .fail_loop_run(
                    user_id,
                    &job.run.id,
                    &job.worker_id,
                    job.fence,
                    RunStatus::Failed,
                    reason,
                    now,
                )
                .map(|_| ())
                .map_err(|_| "settlement_write_failed");
        }
        Settlement::Requeue(reason) => {
            return store
                .requeue_loop_run(
                    user_id,
                    &job.run.id,
                    &job.worker_id,
                    job.fence,
                    reason,
                    job.attempt,
                    now,
                )
                .map(|_| ())
                .map_err(|_| "settlement_write_failed");
        }
        Settlement::Blocked(reason) => (RunStatus::Blocked, *reason),
    };
    store
        .fail_loop_run(
            user_id,
            &job.run.id,
            &job.worker_id,
            job.fence,
            outcome.0,
            outcome.1,
            now,
        )
        .map(|_| ())
        .map_err(|_| "settlement_write_failed")
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A repository on disk, because every question in these tests - is this a
    /// worktree, whose worktree, on which branch - is one only Git can answer.
    struct TestRepository(PathBuf);

    impl TestRepository {
        async fn new() -> Self {
            let path =
                std::env::temp_dir().join(format!("exec-loop-starter-{}", uuid::Uuid::new_v4()));
            std::fs::create_dir_all(&path).unwrap();
            let repository = Self(path);
            repository.run(&["init", "-q", "-b", "main"]).await;
            repository
                .run(&["config", "user.email", "loops-tests@exec.local"])
                .await;
            repository
                .run(&["config", "user.name", "Exec Loop Tests"])
                .await;
            std::fs::write(path_of(&repository).join("README.md"), "hello\n").unwrap();
            repository.run(&["add", "README.md"]).await;
            repository.run(&["commit", "-qm", "initial"]).await;
            repository
        }

        async fn run(&self, args: &[&str]) {
            git(
                &self.0,
                args.iter().map(OsString::from).collect(),
                &cancellation(),
            )
            .await
            .map_err(|_| format!("git {args:?} failed"))
            .unwrap();
        }
    }

    fn path_of(repository: &TestRepository) -> &Path {
        &repository.0
    }

    impl Drop for TestRepository {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn cancellation() -> OperationCancellation {
        let (sender, cancellation) = OperationCancellation::detached();
        // Held for the life of the process: dropping the sender cancels.
        Box::leak(Box::new(sender));
        cancellation
    }

    /// A helper process, not a test.
    ///
    /// It does nothing unless the parent asks by environment variable, which is
    /// how the test below gets a *second operating-system process* holding a
    /// workspace claim. Nothing else can prove what happens when Exec is killed
    /// while Git is still running.
    #[test]
    fn workspace_lock_holder() {
        let Ok(path) = std::env::var("EXEC_TEST_HOLD_WORKSPACE_LOCK") else {
            return;
        };
        let _lock = WorkspaceFileLock::acquire(Path::new(&path))
            .expect("the helper process takes the workspace lock");
        std::thread::sleep(std::time::Duration::from_secs(60));
    }

    /// Filesystem fencing has to survive Exec ending.
    ///
    /// The lease fences the database and the in-process registry fences this
    /// process, and neither can speak for a `git worktree add` that was running
    /// when Exec was killed: Git is its own process and the operating system
    /// does not stop it because its parent died. A restarted Exec finds an
    /// empty registry and a live writer it cannot see.
    ///
    /// The lock the kernel holds is the only thing with the property that
    /// matters: it is released when the holder ends, however it ends, and it is
    /// held for as long as the holder lives.
    #[tokio::test]
    async fn a_second_worker_cannot_enter_a_workspace_until_the_first_process_is_dead() {
        let directory =
            std::env::temp_dir().join(format!("exec-loop-lock-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&directory).unwrap();
        let worktree = directory.join("workspace");

        let mut holder = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "--nocapture",
                "loops::starter::tests::workspace_lock_holder",
            ])
            .env("EXEC_TEST_HOLD_WORKSPACE_LOCK", &worktree)
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .expect("the helper process starts");

        // Wait for the other process to actually hold it, rather than assuming
        // it got there first.
        let mut held = false;
        for _ in 0..100 {
            if WorkspaceFileLock::acquire(&worktree).is_none() {
                held = true;
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
        assert!(held, "the helper process should be holding the workspace");

        // Killed, not asked. This is the case a graceful handover cannot cover.
        holder.kill().unwrap();
        holder.wait().unwrap();

        let mut freed = false;
        for _ in 0..100 {
            if WorkspaceFileLock::acquire(&worktree).is_some() {
                freed = true;
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
        assert!(
            freed,
            "the kernel releases the claim of a process that no longer exists",
        );
        let _ = std::fs::remove_dir_all(&directory);
    }

    /// Losing the lease has to stop Git, not just the bookkeeping.
    ///
    /// `git worktree add` runs the repository's `post-checkout` hook, so this
    /// test has a real Git process genuinely in the middle of creating a
    /// workspace when the claim is taken away. Before the cancellation was
    /// wired to the lease, this call kept running to its five-minute ceiling
    /// while another worker removed and recreated the same directory.
    #[tokio::test]
    async fn losing_the_lease_stops_git_in_the_middle_of_creating_a_workspace() {
        let repository = TestRepository::new().await;
        let root = path_of(&repository).to_path_buf();
        let hooks = root.join(".git/hooks");
        std::fs::create_dir_all(&hooks).unwrap();
        let hook = hooks.join("post-checkout");
        let marker = root.join("hook-ran");
        std::fs::write(
            &hook,
            format!("#!/bin/sh\ntouch '{}'\nsleep 120\n", marker.display()),
        )
        .unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&hook, std::fs::Permissions::from_mode(0o755)).unwrap();
        }

        let worktree = root
            .parent()
            .unwrap()
            .join(format!("exec-loop-worktree-{}", uuid::Uuid::new_v4()));
        let (cancel, cancellation) = OperationCancellation::detached();
        let watched = marker.clone();
        tokio::spawn(async move {
            // Cancel once the hook has actually started, so this tests a Git
            // process genuinely mid-checkout rather than a lucky interval.
            for _ in 0..400 {
                if watched.exists() {
                    break;
                }
                tokio::time::sleep(std::time::Duration::from_millis(50)).await;
            }
            // Exactly what the lease guard does when the claim is gone.
            let _ = cancel.send(true);
        });

        let started = std::time::Instant::now();
        let outcome =
            provision_worktree(&root, &worktree, "loop-run-9", "main", &cancellation).await;
        let elapsed = started.elapsed();

        assert!(
            outcome.is_err(),
            "a cancelled preparation must not report success",
        );
        assert!(
            marker.exists(),
            "the hook never ran, so Git was not actually mid-checkout",
        );
        assert!(
            elapsed < std::time::Duration::from_secs(30),
            "Git kept running for {elapsed:?} after the claim was lost",
        );
        let _ = std::fs::remove_dir_all(&worktree);
    }

    /// A recorded Thread is a claim, not a workspace.
    ///
    /// The worker used to skip provisioning whenever the row existed. A
    /// workspace that had been deleted, emptied, or replaced by an ordinary
    /// folder therefore passed straight through to the report writer, which
    /// created the directories it needed and settled the Run as ready - over
    /// something Git had never heard of.
    #[tokio::test]
    async fn a_directory_git_does_not_recognize_is_never_taken_for_a_workspace() {
        let repository = TestRepository::new().await;
        let root = path_of(&repository).to_path_buf();
        let worktree = root
            .parent()
            .unwrap()
            .join(format!("exec-loop-worktree-{}", uuid::Uuid::new_v4()));

        provision_worktree(&root, &worktree, "loop-run-1", "main", &cancellation())
            .await
            .expect("the worktree is created");
        assert!(
            worktree_is_usable(&root, &worktree, "loop-run-1", &cancellation()).await,
            "a freshly provisioned worktree is usable",
        );
        assert!(
            !worktree_is_usable(&root, &worktree, "another-branch", &cancellation()).await,
            "a worktree on a different branch is not this Run's workspace",
        );

        // The directory disappears, as an external cleanup or a person can
        // make it disappear, and is replaced by an ordinary folder.
        std::fs::remove_dir_all(&worktree).unwrap();
        std::fs::create_dir_all(worktree.join("src")).unwrap();
        assert!(
            !worktree_is_usable(&root, &worktree, "loop-run-1", &cancellation()).await,
            "an ordinary folder is not a workspace, whatever the database remembers",
        );

        // And a worktree of a different repository at the same path is not
        // this Project's either.
        std::fs::remove_dir_all(&worktree).unwrap();
        let other = TestRepository::new().await;
        provision_worktree(
            path_of(&other),
            &worktree,
            "loop-run-1",
            "main",
            &cancellation(),
        )
        .await
        .expect("the other repository provisions its own worktree");
        assert!(
            !worktree_is_usable(&root, &worktree, "loop-run-1", &cancellation()).await,
            "a worktree belonging to another repository is not this Project's workspace",
        );
        let _ = std::fs::remove_dir_all(&worktree);
    }

    fn job_for(run_id: &str) -> ClaimedJob {
        use crate::store::loops::{RunRecord, TriggerKind};
        ClaimedJob {
            run: RunRecord {
                id: run_id.to_string(),
                loop_id: "loop-1".into(),
                project_id: "repository-1".into(),
                trigger_kind: TriggerKind::RunNow,
                status: RunStatus::Preparing,
                scheduled_for_ms: None,
                version: 1,
                definition_version: 1,
                name: "Reduce flaky tests".into(),
                max_run_seconds: 3600,
                deadline_at_ms: None,
                started_at_ms: None,
                terminal_at_ms: None,
                reason_code: None,
                created_at_ms: 1_757_000_000_000,
                updated_at_ms: 1_757_000_000_000,
            },
            objective: "Find the flakiest test.".into(),
            report_timestamp_ms: 1_757_000_000_000,
            fence: 1,
            attempt: 1,
            worker_id: "worker-1".into(),
        }
    }

    /// The report is meant to outlive the directory it was written in, and
    /// committing it is what makes that true. Pinning it is what keeps it true
    /// after the branch is gone.
    ///
    /// Idempotent, because this runs after a settlement that can fail. On the
    /// second attempt there is nothing to commit - the file is already
    /// committed, byte for byte - and `git commit` says so with a non-zero
    /// exit. Reading that as "no commit" forgot a perfectly good one and left
    /// the workspace unreclaimable forever, so the same commit has to come
    /// back every time.
    #[tokio::test]
    async fn committing_a_report_twice_returns_the_same_commit() {
        let repository = TestRepository::new().await;
        let root = path_of(&repository).to_path_buf();
        let worktree = root
            .parent()
            .unwrap()
            .join(format!("exec-loop-worktree-{}", uuid::Uuid::new_v4()));
        provision_worktree(&root, &worktree, "loop-run-2", "main", &cancellation())
            .await
            .expect("the worktree is created");

        let job = job_for("run-2");
        let relative = report::relative_path("loop-1", "run-2");
        report::write(&worktree, &relative, "# Report\n").unwrap();

        let first = commit_report(&worktree, &relative, &job, &cancellation())
            .await
            .expect("the report commits");
        let again = commit_report(&worktree, &relative, &job, &cancellation())
            .await
            .expect("a retry finds the commit it already made");
        assert_eq!(first, again, "a retry must not forget the commit");

        // Committed means readable from the repository itself, which is what
        // lets the workspace be reclaimed later without losing the report.
        let body = report::read_committed(&root, &first, &relative)
            .await
            .expect("the committed report is readable from the repository");
        assert_eq!(body, "# Report\n");

        // And pinned outside `refs/heads`, so it stays readable once the Run's
        // branch is deleted and never shows up in anybody's branch list.
        let pinned = git_stdout(
            &root,
            ["rev-parse", "--verify", "--quiet", &report_ref("run-2")],
            &cancellation(),
        )
        .await
        .expect("the report commit is pinned");
        assert_eq!(pinned.trim(), first);
        let branches = git_stdout(
            &root,
            ["for-each-ref", "--format=%(refname)", "refs/heads"],
            &cancellation(),
        )
        .await
        .unwrap();
        assert!(
            !branches.contains("loop-reports"),
            "a pin must not be a branch",
        );
        let _ = std::fs::remove_dir_all(&worktree);
    }

    /// The boundary this release exists to hold.
    ///
    /// A Loop Run prepares a workspace and stops. If a later change makes the
    /// starter launch a coding agent, a terminal agent, or a harness, it will
    /// have to edit this list, and editing this list is a conversation rather
    /// than an accident.
    /// The point of the whole ownership change, proven on a real repository:
    /// the next Run of a Loop gets the same directory back, with the tracked
    /// tree returned to the base branch and everything Git ignores still there.
    /// That second half is the expensive half - it is `node_modules`.
    #[tokio::test]
    async fn a_later_run_reuses_the_workspace_and_keeps_what_git_ignores() {
        let repository = TestRepository::new().await;
        let root = path_of(&repository);
        // The cache is only invisible to `git status` because the repository
        // says so, which is the same reason it is missing from a fresh
        // checkout in the first place.
        std::fs::write(root.join(".gitignore"), "node_modules/\n").unwrap();
        repository.run(&["add", ".gitignore"]).await;
        repository
            .run(&["commit", "-qm", "ignore dependencies"])
            .await;
        let worktree = root.parent().unwrap().join(format!(
            "exec-loop-starter-workspace-{}",
            uuid::Uuid::new_v4()
        ));
        repository
            .run(&[
                "worktree",
                "add",
                "-q",
                "-b",
                "loop-1",
                worktree.to_str().unwrap(),
                "main",
            ])
            .await;

        // What a first Run leaves behind: a committed report, and a dependency
        // cache that Git never had an opinion about.
        let relative = report::relative_path("loop-1", "run-1");
        report::write(&worktree, &relative, "# First\n").unwrap();
        let job = job_for("run-1");
        let commit = commit_report(&worktree, &relative, &job, &cancellation())
            .await
            .expect("the report is committed on the workspace branch");
        std::fs::create_dir_all(worktree.join("node_modules/left-pad")).unwrap();
        std::fs::write(worktree.join("node_modules/left-pad/index.js"), "cached").unwrap();

        refresh_workspace(root, &worktree, "loop-1", "main", &cancellation())
            .await
            .expect("a clean workspace is handed to the next Run");

        assert!(
            !worktree.join(&relative).exists(),
            "the tracked tree came back to the base branch",
        );
        assert_eq!(
            std::fs::read_to_string(worktree.join("node_modules/left-pad/index.js")).unwrap(),
            "cached",
            "and the dependency cache survived, which is the entire saving",
        );
        // The previous Run's report is still readable, because it was never the
        // working tree that kept it.
        assert_eq!(
            report::read_committed(root, &commit, &relative)
                .await
                .unwrap(),
            "# First\n",
        );

        let _ = std::fs::remove_dir_all(&worktree);
    }

    /// A Loop's branch outlives its directory, so the Run after a reclaim finds
    /// the branch already there. It may be reset - the only thing on it is a
    /// report commit, pinned where a branch cannot lose it - and the report
    /// stays readable afterwards, which is the promise reclaiming made.
    #[tokio::test]
    async fn a_workspace_is_rebuilt_on_a_branch_that_outlived_it() {
        let repository = TestRepository::new().await;
        let root = path_of(&repository);
        let worktree = root.parent().unwrap().join(format!(
            "exec-loop-starter-rebuild-{}",
            uuid::Uuid::new_v4()
        ));
        repository
            .run(&[
                "worktree",
                "add",
                "-q",
                "-b",
                "loop-3",
                worktree.to_str().unwrap(),
                "main",
            ])
            .await;
        let relative = report::relative_path("loop-3", "run-1");
        report::write(&worktree, &relative, "# Reclaimed\n").unwrap();
        let commit = commit_report(&worktree, &relative, &job_for("run-1"), &cancellation())
            .await
            .expect("the report is committed and pinned");

        // What a reclaim leaves: the directory gone, the branch and the pin
        // still there.
        repository
            .run(&["worktree", "remove", worktree.to_str().unwrap()])
            .await;
        assert!(!worktree.exists());

        provision_worktree(root, &worktree, "loop-3", "main", &cancellation())
            .await
            .expect("the next Run rebuilds the workspace on the same branch");
        assert!(worktree.join(".git").exists(), "it is a worktree again");
        assert_eq!(
            report::read_committed(root, &commit, &relative)
                .await
                .unwrap(),
            "# Reclaimed\n",
            "and resetting the branch did not take the report with it",
        );

        let _ = std::fs::remove_dir_all(&worktree);
    }

    /// Reuse means overwriting, so it is allowed only when there is nothing to
    /// lose. Anything a person or an agent left uncommitted stops it, and stops
    /// it without touching the file.
    #[tokio::test]
    async fn a_workspace_holding_unsaved_work_is_never_recycled() {
        let repository = TestRepository::new().await;
        let root = path_of(&repository);
        let worktree = root.parent().unwrap().join(format!(
            "exec-loop-starter-unsaved-{}",
            uuid::Uuid::new_v4()
        ));
        repository
            .run(&[
                "worktree",
                "add",
                "-q",
                "-b",
                "loop-2",
                worktree.to_str().unwrap(),
                "main",
            ])
            .await;
        std::fs::write(worktree.join("README.md"), "half an hour of work\n").unwrap();

        let refused = refresh_workspace(root, &worktree, "loop-2", "main", &cancellation())
            .await
            .expect_err("a workspace with unsaved work is not Exec's to reset");
        assert!(matches!(
            refused,
            Settlement::Blocked("workspace_has_unsaved_work")
        ));
        assert_eq!(
            std::fs::read_to_string(worktree.join("README.md")).unwrap(),
            "half an hour of work\n",
            "and nothing about asking the question changed the file",
        );

        let _ = std::fs::remove_dir_all(&worktree);
    }

    #[test]
    fn the_starter_launches_git_and_nothing_else() {
        let source = include_str!("starter.rs");
        // Split so this test's own text is not one of the matches it counts.
        let needle = concat!("ProcessSpec", "::new(");
        let launches: Vec<&str> = source
            .match_indices(needle)
            .map(|(index, _)| {
                let rest = &source[index + needle.len()..];
                rest.split(',').next().unwrap_or("").trim()
            })
            .collect();
        // `cp` is here for one purpose: asking the filesystem to share blocks
        // with a directory that already exists. It reads and writes nothing
        // else and takes no instruction from a Loop's objective.
        for launched in &launches {
            assert!(
                matches!(*launched, "\"git\"" | "\"cp\""),
                "the starter may only start git and cp; {launched} is a harness by another name",
            );
        }
        // Split for the same reason as the needle above.
        for forbidden in [
            concat!("Harness", "HostRuntime"),
            concat!("harness", "_host"),
            concat!("agent", "_sessions"),
            concat!("pty", "::"),
            concat!("terminal", "_agents"),
        ] {
            assert!(
                !source.contains(forbidden),
                "the starter must not depend on {forbidden}",
            );
        }
    }
}
