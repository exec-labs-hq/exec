//! T8: promoting the winner of an isolated race back to the chat.
//! Files are the engine's: stop the cohort before applying files and record promotion after.
use super::delegate_prepare::delegating_caller;
use super::dispatch_apply::cancel_queued;
use super::finalize::PruneTarget;
use super::identity::{agent_by_id, agent_by_path, Agent};
use super::lease::{acquire_as_parent, holder, release};
use super::stop_operations::{stop_subtree, StopTarget};
use super::system_message::{post, Notice};
use super::worktree_ledger::{parent_worktree, read_facts, WorktreeFacts, FACT_COLUMNS};
use crate::orchestration::address::AgentPath;
use crate::orchestration::message::SystemEvent;
use crate::orchestration::refusal::ServiceRefusal;
use crate::store::{db_error, Store};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};

/// A promotion that has been checked and has stopped the cohort, ready for its files.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PromotionPlan {
    pub run_id: String,
    pub root_worker_id: String,
    pub winner: WorktreeFacts,
    /// The chat's own worktree, which receives the winner's changes.
    pub parent_worktree: String,
    /// The lease key of that worktree.
    pub worktree_key: String,
    /// Everything in the cohort that was still running and is now being stopped.
    pub stopping: Vec<StopTarget>,
    /// Whether the promotion took the chat's write lease, and so gives it back.
    pub took_lease: bool,
}

impl Store {
    /// T8, the ledger half before the files: check the winner, take the chat's lease,
    /// and stop every running worker of the cohort so none writes while files are copied.
    pub fn orchestration_begin_promotion(
        &self,
        conversation_id: &str,
        winner_path: &str,
        now_ms: i64,
    ) -> Result<PromotionPlan, ServiceRefusal> {
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let root = delegating_caller(&transaction, conversation_id)?;
        if !root.path.is_root() {
            return Err(ServiceRefusal::new("not_allowed"));
        }
        let winner = winner_of(&transaction, &root, winner_path)?;
        let parent_worktree = parent_worktree(&transaction, &root.run_id)?;
        let thread_key = root.worktree_key.clone();
        let held_before = holder(&transaction, &thread_key, now_ms)?
            .is_some_and(|h| h.worker_id == root.worker_id);
        if let Err(held) = acquire_as_parent(
            &transaction,
            &thread_key,
            &root.worker_id,
            root.generation,
            now_ms,
        )? {
            return Err(ServiceRefusal::new("lease_held")
                .with("holderPath", held.0.path)
                .with("worktreeKey", held.0.worktree_key)
                .with("sinceMs", held.0.acquired_at_ms));
        }
        let queued: Vec<String> = transaction
            .prepare(
                "SELECT queue_id FROM orchestration_queued_requests
                      WHERE parent_worker_id = ?1 AND isolation = 'worktree'",
            )
            .map_err(db_error)?
            .query_map(params![root.worker_id], |r| r.get(0))
            .map_err(db_error)?
            .collect::<Result<_, _>>()
            .map_err(db_error)?;
        for id in queued {
            cancel_queued(&transaction, &root.run_id, &id, now_ms)?;
        }
        let mut stopping = Vec::new();
        for member in cohort_agents(&transaction, &root)? {
            stopping.extend(stop_subtree(&transaction, &member, now_ms)?.targets);
        }
        transaction.commit().map_err(db_error)?;
        Ok(PromotionPlan {
            run_id: root.run_id,
            root_worker_id: root.worker_id,
            winner,
            parent_worktree,
            worktree_key: thread_key,
            stopping,
            took_lease: !held_before,
        })
    }

    /// A promotion that did not finish gives back the chat's lease it took. The winner's
    /// worktree is kept, so the promotion can be tried again.
    pub fn orchestration_abort_promotion(
        &self,
        plan: &PromotionPlan,
        now_ms: i64,
    ) -> Result<(), String> {
        if !plan.took_lease {
            return Ok(());
        }
        let connection = self.lock_connection()?;
        let thread_key: String = connection
            .query_row(
                "SELECT thread_id FROM runs WHERE id = ?1",
                params![plan.run_id],
                |r| r.get(0),
            )
            .map_err(db_error)?;
        release(&connection, &thread_key, &plan.root_worker_id, now_ms)?;
        Ok(())
    }

    /// T8, the ledger half after the files: the winner is promoted. Returns the whole
    /// cohort's worktrees, which are now to be removed.
    pub fn orchestration_complete_promotion(
        &self,
        plan: &PromotionPlan,
        result_commit_sha: &str,
        now_ms: i64,
    ) -> Result<Vec<PruneTarget>, String> {
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        transaction
            .execute(
                "UPDATE orchestration_workers SET promoted_at_ms = ?2, result_commit_sha = ?3
                 WHERE id = ?1 AND promoted_at_ms IS NULL",
                params![plan.winner.worker_id, now_ms, result_commit_sha],
            )
            .map_err(db_error)?;
        let (root_path, thread_key): (String, String) = transaction
            .query_row(
                "SELECT worker.path, run.thread_id FROM orchestration_workers AS worker
                 JOIN runs AS run ON run.id = worker.run_id WHERE worker.id = ?1",
                params![plan.root_worker_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map_err(db_error)?;
        post(
            &transaction,
            &Notice {
                run_id: &plan.run_id,
                to_worker_id: &plan.root_worker_id,
                to_path: &root_path,
                about_worker_id: &plan.winner.worker_id,
                event: SystemEvent::Promoted,
                text: &format!("{} was promoted.", plan.winner.path),
                key: &format!("promoted:{}", plan.winner.worker_id),
                now_ms,
            },
        )?;
        if plan.took_lease {
            release(&transaction, &thread_key, &plan.root_worker_id, now_ms)?;
        }
        let targets = cohort_worktrees(&transaction, &plan.run_id, &plan.root_worker_id)?;
        transaction.commit().map_err(db_error)?;
        Ok(targets)
    }
}

/// The isolated child of the root at `path` that may still be promoted, with a
/// worktree seeded and not yet promoted or removed.
fn winner_of(
    connection: &Connection,
    root: &Agent,
    path: &str,
) -> Result<WorktreeFacts, ServiceRefusal> {
    let invalid = || ServiceRefusal::new("invalid_winner_path");
    let path = AgentPath::parse(path).map_err(|_| invalid())?;
    if path.parent().as_ref() != Some(&root.path) {
        return Err(invalid());
    }
    let agent = agent_by_path(connection, &root.run_id, &path)?.ok_or_else(invalid)?;
    let (facts, state, promoted, cleaned) = connection
        .query_row(
            &format!(
                "SELECT {FACT_COLUMNS}, worker.state, worker.promoted_at_ms, worker.worktree_cleaned_at_ms
                 FROM orchestration_workers AS worker
                 WHERE worker.id = ?1 AND worker.isolation = 'worktree'"
            ),
            params![agent.worker_id],
            |r| {
                Ok((
                    read_facts(r)?,
                    r.get::<_, String>(8)?,
                    r.get::<_, Option<i64>>(9)?,
                    r.get::<_, Option<i64>>(10)?,
                ))
            },
        )
        .optional()
        .map_err(db_error)?
        .ok_or_else(invalid)?;
    // A promotion closes every candidate that existed by then, even when the
    // promoted worktree has already been cleaned. Later-created racers form a new round.
    let sibling_promoted: bool = connection
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM orchestration_workers
                           WHERE parent_worker_id = ?1 AND promoted_at_ms >=
                             (SELECT created_at_ms FROM orchestration_workers WHERE id = ?2))",
            params![root.worker_id, agent.worker_id],
            |r| r.get(0),
        )
        .map_err(db_error)?;
    if promoted.is_some() || cleaned.is_some() || sibling_promoted {
        return Err(ServiceRefusal::new("already_promoted"));
    }
    // A winner that is running or finished well. One a promotion itself stopped has
    // its result recorded, so a promotion that failed afterwards can be tried again.
    let promotable = match state.as_str() {
        "failed" => false,
        "stopped" => facts.result_commit_sha.is_some(),
        _ => true,
    };
    if !promotable {
        return Err(invalid());
    }
    if facts.seed_commit_sha.is_none() || facts.worktree_path.is_none() {
        return Err(invalid());
    }
    Ok(facts)
}

/// The root's isolated children that still have a running attempt.
fn cohort_agents(connection: &Connection, root: &Agent) -> Result<Vec<Agent>, String> {
    let ids: Vec<String> = connection
        .prepare(
            "SELECT worker.id FROM orchestration_workers AS worker
             JOIN orchestration_worker_attempts AS attempt
               ON attempt.worker_id = worker.id AND attempt.generation = worker.current_generation
             WHERE worker.parent_worker_id = ?1 AND worker.isolation = 'worktree'
               AND worker.worktree_cleaned_at_ms IS NULL AND attempt.state IN ('admitting', 'running')
             ORDER BY worker.created_at_ms, worker.id",
        )
        .map_err(db_error)?
        .query_map(params![root.worker_id], |r| r.get(0))
        .map_err(db_error)?
        .collect::<Result<_, _>>()
        .map_err(db_error)?;
    ids.iter()
        .filter_map(|id| agent_by_id(connection, id).transpose())
        .collect()
}

/// Every isolated worktree of the root's children that is still on disk.
fn cohort_worktrees(
    connection: &Connection,
    run_id: &str,
    root_worker_id: &str,
) -> Result<Vec<PruneTarget>, String> {
    connection
        .prepare(
            "SELECT id, child_worktree_id, child_worktree_path FROM orchestration_workers
             WHERE run_id = ?1 AND parent_worker_id = ?2 AND isolation = 'worktree'
               AND child_worktree_id IS NOT NULL AND worktree_cleaned_at_ms IS NULL
             ORDER BY created_at_ms, id",
        )
        .map_err(db_error)?
        .query_map(params![run_id, root_worker_id], |r| {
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
