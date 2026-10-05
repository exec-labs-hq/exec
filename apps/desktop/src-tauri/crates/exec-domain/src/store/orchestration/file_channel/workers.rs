use std::collections::{BTreeMap, BTreeSet};

use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};

use super::super::super::{db_error, Store};

/// The persisted authorization class for a node in an orchestration tree.
///
/// This is intentionally unrelated to a cloud role's display name.  A daemon
/// records the class at admission and later authorizes from this durable fact.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WorkerRole {
    Orchestrator,
    Worker,
}

impl WorkerRole {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Orchestrator => "orchestrator",
            Self::Worker => "worker",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "orchestrator" => Some(Self::Orchestrator),
            "worker" => Some(Self::Worker),
            _ => None,
        }
    }
}

/// Database-resolved identity and worktree for one live file-channel actor.
///
/// The daemon obtains this from SQLite, never from an outbox path.  This keeps
/// path validation and generation fencing rooted in durable state.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileChannelWorker {
    pub run_id: String,
    pub worker_id: String,
    pub generation: i64,
    pub parent_worker_id: Option<String>,
    pub role: WorkerRole,
    pub user_id: String,
    pub thread_id: String,
    pub worktree_path: String,
}

/// A settled control Run whose daemon-owned folder may be reclaimed.
///
/// The Store returns only the durable worktree scope. The daemon decides when
/// reports have been written and then removes this exact run directory.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SettledFileChannelRun {
    pub run_id: String,
    pub worktree_path: String,
}

/// One durable worktree and the control Runs that still own folders beneath it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileChannelWorktree {
    pub worktree_path: String,
    pub live_run_ids: BTreeSet<String>,
}

const LIVE_WORKER_QUERY: &str = "
SELECT run.id,worker.id,worker.current_generation,worker.parent_worker_id,
       worker.role,run.user_id,run.thread_id,thread.worktree_path
FROM orchestration_workers AS worker
JOIN runs AS run ON run.id=worker.run_id
JOIN threads AS thread ON thread.id=run.thread_id AND thread.user_id=run.user_id
JOIN orchestration_worker_attempts AS attempt
  ON attempt.worker_id=worker.id AND attempt.generation=worker.current_generation
WHERE run.phase<>'settled' AND attempt.state IN ('admitting','running')
  AND thread.state='active' AND thread.deleted_at IS NULL";

fn file_channel_worker_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<FileChannelWorker> {
    let role: String = row.get(4)?;
    let role = WorkerRole::parse(&role).ok_or_else(|| {
        rusqlite::Error::InvalidColumnType(4, "role".to_string(), rusqlite::types::Type::Text)
    })?;
    Ok(FileChannelWorker {
        run_id: row.get(0)?,
        worker_id: row.get(1)?,
        generation: row.get(2)?,
        parent_worker_id: row.get(3)?,
        role,
        user_id: row.get(5)?,
        thread_id: row.get(6)?,
        worktree_path: row.get(7)?,
    })
}

impl Store {
    /// List only attempts that may still submit an outbox request.
    pub fn live_file_channel_workers(&self) -> Result<Vec<FileChannelWorker>, String> {
        let guard = self.lock_connection()?;
        let mut statement = guard
            .prepare(&format!(
                "{LIVE_WORKER_QUERY} ORDER BY run.created_at_ms,worker.created_at_ms"
            ))
            .map_err(db_error)?;
        let workers = statement
            .query_map([], file_channel_worker_from_row)
            .map_err(db_error)?
            .map(|row| row.map_err(db_error))
            .collect::<Result<Vec<_>, _>>()?;
        Ok(workers)
    }

    /// Resolve one live attempt for the daemon's generation fence.
    pub fn live_file_channel_worker(
        &self,
        run_id: &str,
        worker_id: &str,
    ) -> Result<Option<FileChannelWorker>, String> {
        self.lock_connection()?
            .query_row(
                &format!("{LIVE_WORKER_QUERY} AND run.id=?1 AND worker.id=?2"),
                params![run_id, worker_id],
                file_channel_worker_from_row,
            )
            .optional()
            .map_err(db_error)
    }

    /// List bounded settled Runs that own a file-control root.
    ///
    /// Flat historical Runs do not have a control root and are intentionally
    /// omitted, so the cleanup path can never remove an unrelated `.exec` tree.
    pub fn settled_file_channel_runs(
        &self,
        limit: i64,
    ) -> Result<Vec<SettledFileChannelRun>, String> {
        let guard = self.lock_connection()?;
        let mut statement = guard
            .prepare(
                "SELECT run.id,thread.worktree_path
                 FROM runs AS run
                 JOIN threads AS thread
                   ON thread.id=run.thread_id AND thread.user_id=run.user_id
                 WHERE run.phase='settled'
                   AND EXISTS(
                     SELECT 1 FROM orchestration_workers AS worker
                     WHERE worker.run_id=run.id
                       AND worker.parent_worker_id IS NULL
                       AND worker.role='orchestrator'
                   )
                 ORDER BY run.ended_at_ms,run.updated_at_ms,run.id
                 LIMIT ?1",
            )
            .map_err(db_error)?;
        let runs = statement
            .query_map([limit.clamp(1, 1_000)], |row| {
                Ok(SettledFileChannelRun {
                    run_id: row.get(0)?,
                    worktree_path: row.get(1)?,
                })
            })
            .map_err(db_error)?
            .map(|row| row.map_err(db_error))
            .collect::<Result<Vec<_>, _>>()?;
        Ok(runs)
    }

    /// List worktrees that have ever owned file-control folders, together with
    /// their active control Runs. Startup reconciliation passes each set to
    /// `sweep_orphaned_run_directories` to remove stale crash leftovers.
    pub fn file_channel_worktrees(&self) -> Result<Vec<FileChannelWorktree>, String> {
        let guard = self.lock_connection()?;
        let mut statement = guard
            .prepare(
                "SELECT thread.worktree_path,run.id,run.phase
                 FROM runs AS run
                 JOIN threads AS thread
                   ON thread.id=run.thread_id AND thread.user_id=run.user_id
                 WHERE EXISTS(
                   SELECT 1 FROM orchestration_workers AS worker
                   WHERE worker.run_id=run.id
                     AND worker.parent_worker_id IS NULL
                     AND worker.role='orchestrator'
                 )
                 ORDER BY thread.worktree_path,run.id",
            )
            .map_err(db_error)?;
        let rows = statement
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                ))
            })
            .map_err(db_error)?
            .map(|row| row.map_err(db_error))
            .collect::<Result<Vec<_>, _>>()?;
        let mut grouped: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
        for (worktree_path, run_id, phase) in rows {
            let live_runs = grouped.entry(worktree_path).or_default();
            if phase != "settled" {
                live_runs.insert(run_id);
            }
        }
        Ok(grouped
            .into_iter()
            .map(|(worktree_path, live_run_ids)| FileChannelWorktree {
                worktree_path,
                live_run_ids,
            })
            .collect())
    }

    /// Create the only directory a live worker is permitted to use for file
    /// control messages. The worktree comes from the durable Run, never an
    /// environment variable or an outbox path.
    pub fn prepare_file_channel_worker_directory(
        &self,
        user_id: &str,
        run_id: &str,
        worker_id: &str,
    ) -> Result<String, String> {
        // Keep admission state and directory creation under the same Store
        // lock. Archival cannot mark the thread until this writer finishes,
        // and a writer arriving after that transition cannot recreate it.
        let guard = self.lock_connection()?;
        let worker = guard
            .query_row(
                &format!("{LIVE_WORKER_QUERY} AND run.id=?1 AND worker.id=?2"),
                params![run_id, worker_id],
                file_channel_worker_from_row,
            )
            .optional()
            .map_err(db_error)?
            .filter(|worker| worker.user_id == user_id)
            .ok_or_else(|| "The file control worker is unavailable.".to_string())?;
        let directory = crate::exec::file_channel::prepare_worker_directory(
            std::path::Path::new(&worker.worktree_path),
            &worker.run_id,
            &worker.worker_id,
        )
        .map_err(|_| "The file control directory is unavailable.".to_string())?;
        drop(guard);
        Ok(directory.to_string_lossy().into_owned())
    }

    /// Return the number of direct-parent edges from a worker to its root.
    /// A malformed cycle is refused rather than turning one request into an
    /// unbounded traversal.
    pub fn worker_depth(&self, run_id: &str, worker_id: &str) -> Result<Option<i64>, String> {
        let guard = self.lock_connection()?;
        let mut current = worker_id.to_string();
        let mut seen = std::collections::HashSet::new();
        let mut depth = 0_i64;
        loop {
            if !seen.insert(current.clone()) {
                return Err("The worker parent chain is invalid.".to_string());
            }
            let parent: Option<Option<String>> = guard
                .query_row(
                    "SELECT parent_worker_id FROM orchestration_workers
                     WHERE id=?1 AND run_id=?2",
                    params![current, run_id],
                    |row| row.get(0),
                )
                .optional()
                .map_err(db_error)?;
            let Some(parent) = parent else {
                return Ok(None);
            };
            let Some(parent) = parent else {
                return Ok(Some(depth));
            };
            current = parent;
            depth = depth.saturating_add(1);
        }
    }
}
