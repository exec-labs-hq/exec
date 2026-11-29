//! The ledger side of an isolated worktree's life: seeded (T7) and pruned (T9).
//! Promotion (T8) is in `promotion.rs`.
//!
//! Files are the engine's, so each step records what happened to them and never
//! does it: seeding names the path and the seed commit, and a prune frees the
//! worktree's lease and its place in the cohort.

use std::collections::HashSet;

use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};

use super::identity::agent_for_conversation;
use crate::orchestration::refusal::ServiceRefusal;
use crate::store::{db_error, Store};

/// What the ledger knows of one isolated worktree.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WorktreeFacts {
    pub worker_id: String,
    pub path: String,
    pub generation: i64,
    pub worktree_id: String,
    pub worktree_path: Option<String>,
    pub base_commit_sha: Option<String>,
    pub seed_commit_sha: Option<String>,
    pub result_commit_sha: Option<String>,
}

/// The isolated worktree an agent works in, with the thread of the chat it came from.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IsolatedWorkspace {
    pub thread_id: String,
    pub path: String,
}

/// The columns [`read_facts`] reads, in order.
pub(super) const FACT_COLUMNS: &str = "worker.id, worker.path, worker.current_generation, worker.child_worktree_id,
    worker.child_worktree_path, worker.base_commit_sha, worker.seed_commit_sha, worker.result_commit_sha";

pub(super) fn read_facts(row: &rusqlite::Row<'_>) -> rusqlite::Result<WorktreeFacts> {
    Ok(WorktreeFacts {
        worker_id: row.get(0)?,
        path: row.get(1)?,
        generation: row.get(2)?,
        worktree_id: row.get(3)?,
        worktree_path: row.get(4)?,
        base_commit_sha: row.get(5)?,
        seed_commit_sha: row.get(6)?,
        result_commit_sha: row.get(7)?,
    })
}

impl Store {
    /// Where the agent behind `conversation_id` works when that is an isolated worktree:
    /// its own, or the one of the isolated agent it works under. `None` for an agent that
    /// shares the chat's worktree, and for one whose worktree is not made yet or is gone.
    ///
    /// Tools that write files use this to keep an isolated agent out of the chat's worktree.
    pub fn orchestration_isolated_workspace(
        &self,
        user_id: &str,
        conversation_id: &str,
    ) -> Result<Option<IsolatedWorkspace>, String> {
        let connection = self.lock_connection()?;
        if let Some(worker) =
            super::sandbox_worker::worker_for_conversation(&connection, conversation_id)?
        {
            if worker.user_id != user_id || !worker.current {
                return Err("The sandbox worker is outside this workspace scope.".into());
            }
            return Ok(Some(IsolatedWorkspace {
                thread_id: worker.thread_id,
                path: worker
                    .path
                    .ok_or("The sandbox worker workspace has yet to be prepared.")?,
            }));
        }
        let Some(agent) = agent_for_conversation(&connection, conversation_id)? else {
            return Ok(None);
        };
        connection
            .query_row(
                "SELECT run.thread_id, owner.child_worktree_path
                 FROM orchestration_workers AS owner JOIN runs AS run ON run.id = owner.run_id
                 WHERE owner.run_id = ?1 AND owner.child_worktree_id = ?2 AND run.user_id = ?3
                   AND owner.child_worktree_path IS NOT NULL AND owner.worktree_cleaned_at_ms IS NULL",
                params![agent.run_id, agent.worktree_key, user_id],
                |r| {
                    Ok(IsolatedWorkspace {
                        thread_id: r.get(0)?,
                        path: r.get(1)?,
                    })
                },
            )
            .optional()
            .map_err(db_error)
    }

    /// The isolated worktree of `worker_id`, if it has one.
    pub fn orchestration_worktree(&self, worker_id: &str) -> Result<Option<WorktreeFacts>, String> {
        self.lock_connection()?
            .query_row(
                &format!(
                    "SELECT {FACT_COLUMNS} FROM orchestration_workers AS worker
                     WHERE worker.id = ?1 AND worker.child_worktree_id IS NOT NULL"
                ),
                params![worker_id],
                read_facts,
            )
            .optional()
            .map_err(db_error)
    }

    /// Keep every recorded worktree until targeted cleanup confirms its removal.
    /// This includes failed workers whose processes may still hold a lease, and
    /// terminal Run candidates whose earlier removal failed. The startup orphan
    /// sweep must not bypass either the lease fence or the retry ledger.
    pub fn orchestration_runs_with_worktrees(&self) -> Result<HashSet<String>, String> {
        self.runs_where("1")
    }

    /// Runs with unleased isolated worktrees due for targeted cleanup.
    pub fn orchestration_runs_to_reap(&self) -> Result<HashSet<String>, String> {
        self.runs_where(super::finalize::PRUNABLE_WORKTREE)
    }

    fn runs_where(&self, condition: &str) -> Result<HashSet<String>, String> {
        self.lock_connection()?
            .prepare(&format!(
                "SELECT DISTINCT worker.run_id FROM orchestration_workers AS worker
                 WHERE worker.isolation = 'worktree' AND worker.child_worktree_id IS NOT NULL
                   AND worker.worktree_cleaned_at_ms IS NULL AND {condition}"
            ))
            .map_err(db_error)?
            .query_map([], |r| r.get(0))
            .map_err(db_error)?
            .collect::<Result<_, _>>()
            .map_err(db_error)
    }

    /// The chat's own worktree for a Run, which an isolated worktree branches from and returns to.
    pub fn orchestration_parent_worktree(&self, run_id: &str) -> Result<String, String> {
        parent_worktree(&*self.lock_connection()?, run_id)
    }

    /// T7: the engine made the worker's worktree. Record where it is and the commit it was seeded at.
    ///
    /// Refused when the attempt is no longer current, or no longer holds its worktree's
    /// lease, because then the worktree belongs to nobody and must not be used.
    pub fn orchestration_record_seeded(
        &self,
        worker_id: &str,
        generation: i64,
        worktree_path: &str,
        base_commit_sha: &str,
        seed_commit_sha: &str,
    ) -> Result<(), ServiceRefusal> {
        let connection = self.lock_connection()?;
        let changed = connection
            .execute(
                "UPDATE orchestration_workers
                 SET child_worktree_path = ?3, base_commit_sha = ?4, seed_commit_sha = ?5
                 WHERE id = ?1 AND current_generation = ?2 AND isolation = 'worktree'
                   AND worktree_cleaned_at_ms IS NULL
                   AND EXISTS (SELECT 1 FROM worktree_write_leases AS lease
                               WHERE lease.worktree_key = orchestration_workers.child_worktree_id
                                 AND lease.holder_worker_id = ?1 AND lease.holder_generation = ?2)",
                params![
                    worker_id,
                    generation,
                    worktree_path,
                    base_commit_sha,
                    seed_commit_sha
                ],
            )
            .map_err(db_error)?;
        if changed != 1 {
            return Err(ServiceRefusal::new("stale_attempt"));
        }
        Ok(())
    }

    /// The commit the engine made of a worker's end state, for a result that did not bring one.
    pub fn orchestration_record_result_commit(
        &self,
        worker_id: &str,
        result_commit_sha: &str,
    ) -> Result<(), String> {
        self.lock_connection()?
            .execute(
                "UPDATE orchestration_workers SET result_commit_sha = ?2
                 WHERE id = ?1 AND isolation = 'worktree'",
                params![worker_id, result_commit_sha],
            )
            .map_err(db_error)?;
        Ok(())
    }

    /// T9: the engine removed these worktrees. Free their leases and their places in the cohort.
    pub fn orchestration_record_pruned(
        &self,
        worker_ids: &[String],
        now_ms: i64,
    ) -> Result<(), String> {
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        for worker_id in worker_ids {
            // The fence row goes with its lease, since nothing will ever hold this key again.
            transaction
                .execute(
                    "DELETE FROM worktree_write_lease_fences WHERE worktree_key =
                       (SELECT child_worktree_id FROM orchestration_workers WHERE id = ?1)",
                    params![worker_id],
                )
                .map_err(db_error)?;
            transaction
                .execute(
                    "UPDATE orchestration_workers SET worktree_cleaned_at_ms = COALESCE(worktree_cleaned_at_ms, ?2)
                     WHERE id = ?1 AND isolation = 'worktree'",
                    params![worker_id, now_ms],
                )
                .map_err(db_error)?;
        }
        transaction.commit().map_err(db_error)
    }
}

pub(super) fn parent_worktree(connection: &Connection, run_id: &str) -> Result<String, String> {
    connection
        .query_row(
            "SELECT thread.worktree_path FROM runs AS run JOIN threads AS thread ON thread.id = run.thread_id
             WHERE run.id = ?1",
            params![run_id],
            |r| r.get(0),
        )
        .map_err(db_error)
}
