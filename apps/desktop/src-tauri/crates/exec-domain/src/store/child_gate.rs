//! The gate between a Loop Run settling and a child being admitted.
//!
//! A report must not settle a Run while a child can still be admitted, queued,
//! or running, and a child must not start under a Run that has settled. Both
//! decisions are made inside an immediate transaction, and SQLite allows one
//! writer, so exactly one of the two wins: either the child is admitted first
//! and the settlement sees it, or the settlement commits first and the child
//! sees a closed gate.
//!
//! This is the only module that knows which tables hold a Run's children.

use rusqlite::{params, Connection, OptionalExtension, Transaction};

use super::db_error;

/// What still belongs to a Run.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Outstanding {
    pub queued: i64,
    pub admitting: i64,
    pub running: i64,
}

impl Outstanding {
    pub fn is_idle(self) -> bool {
        self.queued + self.admitting + self.running == 0
    }
}

pub fn outstanding(connection: &Connection, run_id: &str) -> Result<Outstanding, String> {
    let queued: i64 = connection
        .query_row(
            "SELECT COUNT(*) FROM orchestration_queued_requests WHERE parent_run_id=?1",
            [run_id],
            |row| row.get(0),
        )
        .map_err(db_error)?;
    let active = |state: &str| -> Result<i64, String> {
        connection
            .query_row(
                "SELECT COUNT(*)
                 FROM orchestration_worker_attempts AS attempt
                 JOIN orchestration_workers AS worker ON worker.id=attempt.worker_id
                 WHERE worker.run_id=?1 AND attempt.state=?2
                   AND NOT (worker.parent_worker_id IS NULL AND worker.role='orchestrator')",
                params![run_id, state],
                |row| row.get(0),
            )
            .map_err(db_error)
    };
    Ok(Outstanding {
        queued,
        admitting: active("admitting")?,
        running: active("running")?,
    })
}

/// Close admission under `run_id` if nothing is outstanding. The gate is
/// persisted only here, by the caller's own settlement transaction.
pub fn close_if_idle(
    transaction: &Transaction<'_>,
    run_id: &str,
    now_ms: i64,
) -> Result<Result<(), Outstanding>, String> {
    let pending = outstanding(transaction, run_id)?;
    if !pending.is_idle() {
        return Ok(Err(pending));
    }
    force_close(transaction, run_id, now_ms)?;
    Ok(Ok(()))
}

/// Close admission whatever is outstanding: a forced settlement (the time limit,
/// a stop, a claim failure). The caller then cancels the outstanding work.
pub fn force_close(transaction: &Transaction<'_>, run_id: &str, now_ms: i64) -> Result<(), String> {
    transaction
        .execute(
            "UPDATE runs SET children_closed_at_ms=COALESCE(children_closed_at_ms,?2) WHERE id=?1",
            params![run_id, now_ms],
        )
        .map_err(db_error)?;
    Ok(())
}

/// The Loop Run a conversation belongs to, when its newest Run is one.
pub struct LoopParent {
    pub run_id: String,
    pub open: bool,
}

pub fn loop_parent(
    connection: &Connection,
    parent_conversation_id: &str,
) -> Result<Option<LoopParent>, String> {
    let newest: Option<(String, Option<String>, String, Option<i64>)> = connection
        .query_row(
            "SELECT id,loop_id,phase,children_closed_at_ms FROM runs
             WHERE parent_conversation_id=?1
             ORDER BY created_at_ms DESC,attempt_no DESC LIMIT 1",
            [parent_conversation_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .optional()
        .map_err(db_error)?;
    Ok(newest.and_then(|(run_id, loop_id, phase, closed)| {
        loop_id.map(|_| LoopParent {
            run_id,
            open: phase != "settled" && closed.is_none(),
        })
    }))
}

/// The exact Run a queued child belongs to: the parent conversation's live Run.
pub fn live_parent_run(
    connection: &Connection,
    parent_conversation_id: &str,
) -> Result<Option<String>, String> {
    connection
        .query_row(
            "SELECT id FROM runs WHERE parent_conversation_id=?1 AND phase<>'settled'
             ORDER BY created_at_ms DESC LIMIT 1",
            [parent_conversation_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(db_error)
}

/// Delete every queued child of `run_id`. Idempotent: the work was never
/// admitted, so there is nothing else to undo.
pub fn cancel_queued(connection: &Connection, run_id: &str) -> Result<usize, String> {
    connection
        .execute(
            "DELETE FROM orchestration_queued_requests WHERE parent_run_id=?1",
            [run_id],
        )
        .map_err(db_error)
}

#[cfg(test)]
#[path = "child_gate_tests.rs"]
mod tests;
