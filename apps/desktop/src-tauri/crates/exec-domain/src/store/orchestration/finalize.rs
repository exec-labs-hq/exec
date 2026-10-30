//! What every terminal state of a worker does besides ending its attempt.
//!
//! A worker ends exactly once, and the same transaction that ends it also closes
//! its gate, cuts its open questions, leaves its capability able only to read
//! back, and tells its parent. Unleased failed worktrees are named for pruning.
//! Successful candidates wait for promotion while their Run remains live.

use rusqlite::{params, Connection, OptionalExtension};

use super::gate::close as close_gate;
use super::messages_questions::resolve_questions_from;
use super::system_message::{post, Notice};
use crate::orchestration::delegation_policy::READBACK_MS;
use crate::orchestration::message::{Resolution, SystemEvent};
use crate::store::db_error;
use crate::store::mcp_capabilities::downgrade_to_readback;

/// A worker's isolated worktree that is still on disk and should be removed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PruneTarget {
    pub worker_id: String,
    pub worktree_id: String,
    pub path: Option<String>,
}

struct Ended {
    run_id: String,
    /// Absent only for a worker admitted by the older single-worker admission,
    /// which the delegate transaction replaces. Such a worker has no address, so
    /// there is nobody to tell and no question under its name.
    path: Option<String>,
    parent_worker_id: Option<String>,
    parent_path: Option<String>,
    conversation_id: Option<String>,
}

fn read_ended(
    connection: &Connection,
    worker_id: &str,
    generation: i64,
) -> Result<Option<Ended>, String> {
    connection
        .query_row(
            "SELECT worker.run_id, worker.path, worker.parent_worker_id, parent.path,
                    (SELECT attempt.child_conversation_id FROM orchestration_worker_attempts AS attempt
                     WHERE attempt.worker_id = worker.id AND attempt.generation = ?2)
             FROM orchestration_workers AS worker
             LEFT JOIN orchestration_workers AS parent ON parent.id = worker.parent_worker_id
             WHERE worker.id = ?1",
            params![worker_id, generation],
            |r| {
                Ok(Ended {
                    run_id: r.get(0)?,
                    path: r.get(1)?,
                    parent_worker_id: r.get(2)?,
                    parent_path: r.get(3)?,
                    conversation_id: r.get(4)?,
                })
            },
        )
        .optional()
        .map_err(db_error)
}

/// The effects of a worker having just ended, in the transaction that ended it.
///
/// `how` is the attempt's end: `succeeded`, `failed`, or `stopped`.
pub(super) fn after_settle(
    connection: &Connection,
    worker_id: &str,
    generation: i64,
    how: &str,
    now_ms: i64,
) -> Result<(), String> {
    let Some(ended) = read_ended(connection, worker_id, generation)? else {
        return Ok(());
    };
    close_gate(connection, worker_id, now_ms)?;
    if let Some(conversation) = &ended.conversation_id {
        downgrade_to_readback(connection, conversation, now_ms + READBACK_MS)?;
    }
    let Some(path) = &ended.path else {
        return Ok(());
    };
    resolve_questions_from(connection, &ended.run_id, path, Resolution::Stopped, now_ms)?;
    let (Some(parent_id), Some(parent_path)) = (&ended.parent_worker_id, &ended.parent_path) else {
        return Ok(());
    };
    let verb = match how {
        "succeeded" => "finished",
        "failed" => "failed",
        _ => "was stopped",
    };
    post(
        connection,
        &Notice {
            run_id: &ended.run_id,
            to_worker_id: parent_id,
            to_path: parent_path,
            about_worker_id: worker_id,
            event: SystemEvent::Settled,
            text: &format!("{path} {verb}."),
            key: &format!("settled:{worker_id}:{generation}"),
            now_ms,
        },
    )
}

/// A failed candidate can be removed immediately. Successful candidates wait for
/// the Run to end. Any lease on the worktree, including a descendant's, fences removal.
pub(super) const PRUNABLE_WORKTREE: &str = "
    NOT EXISTS (SELECT 1 FROM worktree_write_leases AS lease
                WHERE lease.worktree_key = worker.child_worktree_id)
    AND (worker.state = 'failed'
         OR (worker.state = 'stopped' AND worker.result_commit_sha IS NULL)
         OR (worker.state IN ('completed', 'stopped') AND (
             EXISTS (SELECT 1 FROM runs AS run
                     WHERE run.id = worker.run_id AND run.phase = 'settled')
             OR EXISTS (SELECT 1 FROM orchestration_workers AS root
                        WHERE root.run_id = worker.run_id AND root.parent_worker_id IS NULL
                          AND root.state IN ('completed', 'failed', 'stopped')))))";

/// Unleased isolated worktrees that failed or no longer await promotion in a live Run.
pub fn prunable_worktrees(
    connection: &Connection,
    run_id: &str,
) -> Result<Vec<PruneTarget>, String> {
    connection
        .prepare(&format!(
            "SELECT worker.id, worker.child_worktree_id, worker.child_worktree_path
                 FROM orchestration_workers AS worker
                 WHERE worker.run_id = ?1 AND worker.isolation = 'worktree'
                   AND worker.child_worktree_id IS NOT NULL
                   AND worker.worktree_cleaned_at_ms IS NULL AND {PRUNABLE_WORKTREE}
                 ORDER BY worker.created_at_ms, worker.id"
        ))
        .map_err(db_error)?
        .query_map(params![run_id], |r| {
            Ok(PruneTarget {
                worker_id: r.get(0)?,
                worktree_id: r.get(1)?,
                path: r.get(2)?,
            })
        })
        .map_err(db_error)?
        .collect::<Result<_, _>>()
        .map_err(db_error)
}

/// How a worker that sent its result ended: `ok` means succeeded, anything else failed.
/// `None` while it has sent none.
pub fn reported_ending(
    connection: &Connection,
    worker_id: &str,
) -> Result<Option<(&'static str, Option<&'static str>)>, String> {
    let outcome: Option<String> = connection
        .query_row(
            "SELECT outcome FROM orchestration_messages
             WHERE from_worker_id = ?1 AND kind = 'result' ORDER BY run_seq DESC LIMIT 1",
            params![worker_id],
            |r| r.get(0),
        )
        .optional()
        .map_err(db_error)?;
    Ok(outcome.map(|outcome| {
        if outcome == "ok" {
            ("succeeded", None)
        } else {
            ("failed", Some("reported_failed"))
        }
    }))
}

/// Where a worker sits: the Run it belongs to and the parent to tell about it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WorkerContext {
    pub run_id: String,
    pub parent_worker_id: Option<String>,
}

impl crate::store::Store {
    pub fn orchestration_worker_context(
        &self,
        worker_id: &str,
    ) -> Result<Option<WorkerContext>, String> {
        self.lock_connection()?
            .query_row(
                "SELECT run_id, parent_worker_id FROM orchestration_workers WHERE id = ?1",
                params![worker_id],
                |r| {
                    Ok(WorkerContext {
                        run_id: r.get(0)?,
                        parent_worker_id: r.get(1)?,
                    })
                },
            )
            .optional()
            .map_err(db_error)
    }

    /// The isolated worktrees of `run_id` that should be removed. See [`prunable_worktrees`].
    pub fn orchestration_prunable_worktrees(
        &self,
        run_id: &str,
    ) -> Result<Vec<PruneTarget>, String> {
        prunable_worktrees(&*self.lock_connection()?, run_id)
    }

    /// How a worker that sent its result ended. See [`reported_ending`].
    pub fn orchestration_reported_ending(
        &self,
        worker_id: &str,
    ) -> Result<Option<(&'static str, Option<&'static str>)>, String> {
        reported_ending(&*self.lock_connection()?, worker_id)
    }
}
