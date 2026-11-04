//! T6: what a new daemon epoch does with the swarm's live attempts.
//!
//! No process survives a restart, so every live attempt is gone. A worker that
//! had already reported finishes as it reported. Any other worker lost its
//! process, which is a transient failure, so it gets one more attempt with the
//! same role and the same frozen inputs, up to two times, and then fails.
//! Work that finished is never run again. A personal writer whose effects are
//! unknown remains interrupted for review instead of replaying those effects.

use rusqlite::{params, Connection, TransactionBehavior};

use super::admission_support::record_observation;
use super::attempts::settle_worker_attempt_in_transaction;
use super::finalize::reported_ending;
use super::messages_questions::resolve_questions_from;
use crate::orchestration::delegation_policy::MAX_ATTEMPT_RETRIES;
use crate::orchestration::message::Resolution;
use crate::store::{db_error, Store};

#[path = "personal_reconcile.rs"]
mod personal;

#[cfg(test)]
#[path = "personal_reconcile_tests.rs"]
mod personal_reconcile_tests;

/// What reconciling did, so the engine can launch the new attempts.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Reconciled {
    /// Workers given a new attempt: `(worker_id, new generation)`.
    pub retried: Vec<(String, i64)>,
    /// Workers that ended, with how.
    pub ended: Vec<(String, &'static str)>,
}

struct Lost {
    worker_id: String,
    generation: i64,
    run_id: String,
    path: String,
    retry_count: i64,
    settling: bool,
    candidate_position: i64,
    interface_mode: String,
    harness_id: String,
    model_id: Option<String>,
    model_effort: Option<String>,
    conversation_id: Option<String>,
    may_have_mutated: bool,
}

impl Store {
    /// Reconcile every live attempt of a swarm worker, once, in one commit.
    ///
    /// Bounded by the number of live attempts, which the machine ceiling bounds.
    pub fn orchestration_reconcile(&self, now_ms: i64) -> Result<Reconciled, String> {
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let mut report = Reconciled::default();
        let attempts = live_attempts(&transaction)?;
        let initial_endings = personal::initial_endings(&attempts);
        for lost in attempts {
            reconcile_one(&transaction, &lost, &initial_endings, now_ms, &mut report)?;
        }
        transaction.commit().map_err(db_error)?;
        Ok(report)
    }
}

fn live_attempts(connection: &Connection) -> Result<Vec<Lost>, String> {
    connection
        .prepare(
            "SELECT worker.id, worker.current_generation, worker.run_id, worker.path,
                    worker.retry_count, worker.turn_phase = 'settling',
                    attempt.candidate_position, attempt.interface_mode, attempt.harness_id,
                    attempt.model_id, attempt.model_effort, attempt.child_conversation_id,
                    attempt.may_have_mutated
             FROM orchestration_workers AS worker
             JOIN orchestration_worker_attempts AS attempt
               ON attempt.worker_id = worker.id AND attempt.generation = worker.current_generation
             WHERE attempt.state IN ('admitting', 'running')
               AND worker.parent_worker_id IS NOT NULL AND worker.path IS NOT NULL
             ORDER BY worker.created_at_ms, worker.id",
        )
        .map_err(db_error)?
        .query_map([], |r| {
            Ok(Lost {
                worker_id: r.get(0)?,
                generation: r.get(1)?,
                run_id: r.get(2)?,
                path: r.get(3)?,
                retry_count: r.get(4)?,
                settling: r.get(5)?,
                candidate_position: r.get(6)?,
                interface_mode: r.get(7)?,
                harness_id: r.get(8)?,
                model_id: r.get(9)?,
                model_effort: r.get(10)?,
                conversation_id: r.get(11)?,
                may_have_mutated: r.get(12)?,
            })
        })
        .map_err(db_error)?
        .collect::<Result<_, _>>()
        .map_err(db_error)
}

fn reconcile_one(
    connection: &Connection,
    lost: &Lost,
    initial_endings: &personal::InitialEndings,
    now_ms: i64,
    report: &mut Reconciled,
) -> Result<(), String> {
    let personal_scope = !lost.settling && personal::owns_worker(connection, &lost.worker_id)?;
    let stop_reason = if personal_scope {
        personal::stop_reason(
            connection,
            &lost.worker_id,
            lost.generation,
            initial_endings,
        )?
    } else {
        None
    };
    let ending: Option<(&'static str, Option<&str>)> = if lost.settling {
        // Its result decides, and a stop that was already under way finishes as stopped.
        Some(
            reported_ending(connection, &lost.worker_id)?
                .unwrap_or(("stopped", Some("user_stopped"))),
        )
    } else if let Some(reason) = stop_reason.as_deref() {
        Some(("stopped", Some(reason)))
    } else if lost.may_have_mutated && personal_scope {
        Some(("stopped", Some("app_restart")))
    } else if lost.retry_count >= MAX_ATTEMPT_RETRIES {
        Some(("failed", Some("retries_exhausted")))
    } else {
        None
    };
    match ending {
        Some((state, code)) => {
            settle_worker_attempt_in_transaction(
                connection,
                &lost.worker_id,
                lost.generation,
                state,
                code,
                now_ms,
            )?;
            report.ended.push((lost.worker_id.clone(), state));
        }
        None => {
            retry(connection, lost, now_ms)?;
            report
                .retried
                .push((lost.worker_id.clone(), lost.generation + 1));
        }
    }
    Ok(())
}

/// A new attempt for a worker whose process was lost: the next generation, on the same
/// candidate, holding the same lease. The lost attempt stays as the record of what happened.
fn retry(connection: &Connection, lost: &Lost, now_ms: i64) -> Result<(), String> {
    let next = lost.generation + 1;
    connection
        .execute(
            "UPDATE orchestration_worker_attempts
             SET state = 'failed', failure_code = 'lost', ended_at_ms = ?3
             WHERE worker_id = ?1 AND generation = ?2",
            params![lost.worker_id, lost.generation, now_ms],
        )
        .map_err(db_error)?;
    connection
        .execute(
            "INSERT INTO orchestration_worker_attempts(
               worker_id, generation, candidate_position, interface_mode, harness_id, model_id,
               model_effort, state, may_have_mutated
             ) VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7, 'admitting', 0)",
            params![
                lost.worker_id,
                next,
                lost.candidate_position,
                lost.interface_mode,
                lost.harness_id,
                lost.model_id,
                lost.model_effort
            ],
        )
        .map_err(db_error)?;
    connection
        .execute(
            "UPDATE orchestration_workers
             SET current_generation = ?2, state = 'starting', retry_count = retry_count + 1,
                 turn_phase = 'running', idle_reason = NULL, status_state = 'starting',
                 status_updated_at_ms = ?3, updated_at_ms = ?3
             WHERE id = ?1",
            params![lost.worker_id, next, now_ms],
        )
        .map_err(db_error)?;
    connection
        .execute(
            "UPDATE worktree_write_leases SET holder_generation = ?3
             WHERE holder_worker_id = ?1 AND holder_generation = ?2",
            params![lost.worker_id, lost.generation, next],
        )
        .map_err(db_error)?;
    resolve_questions_from(
        connection,
        &lost.run_id,
        &lost.path,
        Resolution::Retried,
        now_ms,
    )?;
    if let Some(conversation) = &lost.conversation_id {
        connection
            .execute(
                "UPDATE mcp_conversation_capabilities
                 SET revoked_at_ms = COALESCE(revoked_at_ms, ?2) WHERE conversation_id = ?1",
                params![conversation, now_ms],
            )
            .map_err(db_error)?;
    }
    record_observation(
        connection,
        &lost.worker_id,
        next,
        now_ms,
        "admitted",
        None,
        Some("lost"),
    )
}
