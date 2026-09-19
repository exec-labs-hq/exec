//! The compact, cursor-paged worker list an orchestrator polls every turn.
//!
//! [`crate::store::Store::thread_orchestration`] returns everything about
//! every worker. That is the right shape for rendering a run and the wrong
//! shape for an orchestrator: over a multi-week plan a run accumulates
//! hundreds of settled workers, and a read whose cost grows with total work
//! done gets slower every day until it stops being usable.
//!
//! This read is bounded by *what changed*. The orchestrator keeps a cursor,
//! asks for rows past it, and gets back only the handful that moved. Day 30
//! costs the same as day 1.
//!
//! The cursor is keyset, not an offset and not a bare timestamp:
//! `(updated_at_ms, id)` compared lexicographically. Two workers can easily
//! settle in the same millisecond, and a bare-timestamp cursor silently drops
//! whichever one sorts second. Including the id makes the order total, so no
//! row is ever skipped and none is returned twice.

use rusqlite::{Row, params};

use super::super::{Store, db_error};
use super::types::{InterfaceMode, WorkerLiveness};
use super::worker_view::derive_liveness_for_row;

/// The most rows one delta read may return.
///
/// A bound the caller cannot raise. The orchestrator pages with the returned
/// cursor, so a large backlog costs several small reads instead of one
/// unbounded one that could stall the daemon holding the connection.
pub const WORKER_DIGEST_PAGE_MAX: i64 = 100;

/// One worker, reduced to what an orchestrator needs in order to decide
/// whether to look closer.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkerDigest {
    pub worker_id: String,
    /// The plan task this worker executes, when it came from a plan. This is
    /// what lets an orchestrator reason about its plan instead of about
    /// opaque worker ids it would otherwise have to remember.
    pub exec_task_id: Option<String>,
    pub role_name: String,
    pub title: String,
    pub liveness: WorkerLiveness,
    pub generation: i64,
    pub holds_write_lease: bool,
    /// Unacknowledged mailbox entries on the current generation.
    ///
    /// The single most useful field here: it tells the orchestrator which
    /// workers are worth a full `status` call and which can be left alone.
    pub pending_mail: i64,
    /// How long a still-queued request has been waiting. `None` once started.
    pub queued_for_ms: Option<i64>,
    pub updated_at_ms: i64,
    /// Opaque position marker. Pass the last one back as `since`.
    pub cursor: String,
}

/// One page of changed workers, plus where to resume.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkerDigestPage {
    pub workers: Vec<WorkerDigest>,
    /// Cursor to pass as `since` next time. Unchanged from the request when
    /// nothing moved, so an idle orchestrator can loop without drifting.
    pub cursor: String,
    /// True when more rows were available than the page could carry.
    pub has_more: bool,
}

/// The cursor that precedes every row.
pub const WORKER_DIGEST_START: &str = "0:";

fn encode_cursor(updated_at_ms: i64, worker_id: &str) -> String {
    format!("{updated_at_ms}:{worker_id}")
}

/// Split a cursor into its ordering parts.
///
/// An unparseable cursor reads as the beginning rather than erroring. A
/// corrupt cursor should cost the orchestrator one redundant page, not a
/// failed turn it cannot recover from on its own.
fn decode_cursor(cursor: &str) -> (i64, String) {
    match cursor.split_once(':') {
        Some((time, id)) => (time.parse().unwrap_or(0), id.to_string()),
        None => (0, String::new()),
    }
}

/// Columns the digest reads, in the order [`read_digest`] expects.
const DIGEST_COLUMNS: &str = "
    worker.id, worker.exec_task_id, worker.role_name, worker.title,
    worker.current_generation, worker.updated_at_ms,
    attempt.interface_mode, attempt.state,
    conversation.state, conversation.updated_at,
    attempt.activity_state, attempt.activity_at_ms,
    lease.holder_worker_id,
    (SELECT COUNT(*) FROM orchestration_mailbox AS box
      WHERE box.worker_id = worker.id
        AND box.generation = worker.current_generation
        AND box.acknowledged_at_ms IS NULL)";

fn read_digest(row: &Row<'_>, now_ms: i64) -> rusqlite::Result<WorkerDigest> {
    let worker_id: String = row.get(0)?;
    let updated_at_ms: i64 = row.get(5)?;
    let interface_mode = InterfaceMode::parse(&row.get::<_, String>(6)?);
    let attempt_state: String = row.get(7)?;
    let conversation_state: Option<String> = row.get(8)?;
    // The ledger stores conversation times in seconds.
    let conversation_updated_at_ms: Option<i64> =
        row.get::<_, Option<i64>>(9)?.map(|seconds| seconds * 1000);
    let activity_state: Option<String> = row.get(10)?;
    let activity_at_ms: Option<i64> = row.get(11)?;
    let last_event_at_ms = conversation_updated_at_ms
        .or(activity_at_ms)
        .unwrap_or(updated_at_ms)
        .max(updated_at_ms);

    Ok(WorkerDigest {
        cursor: encode_cursor(updated_at_ms, &worker_id),
        worker_id,
        exec_task_id: row.get(1)?,
        role_name: row.get(2)?,
        title: row.get(3)?,
        // Derived by the same function the full view uses. Two ways to decide
        // a worker's status is one way too many.
        liveness: derive_liveness_for_row(
            interface_mode,
            &attempt_state,
            conversation_state.as_deref(),
            activity_state.as_deref(),
            last_event_at_ms,
            now_ms,
        ),
        generation: row.get(4)?,
        holds_write_lease: row.get::<_, Option<String>>(12)?.is_some(),
        pending_mail: row.get(13)?,
        queued_for_ms: None,
        updated_at_ms,
    })
}

impl Store {
    /// Workers whose state moved past `since`, oldest change first.
    ///
    /// Scoped to one thread so an orchestrator sees its own run and nothing
    /// else. Pass [`WORKER_DIGEST_START`] to read from the beginning.
    pub fn worker_digests_since(
        &self,
        user_id: &str,
        thread_id: &str,
        since: &str,
        limit: i64,
        now_ms: i64,
    ) -> Result<WorkerDigestPage, String> {
        let limit = limit.clamp(1, WORKER_DIGEST_PAGE_MAX);
        let (since_ms, since_id) = decode_cursor(since);
        let guard = self.lock_connection()?;

        // Keyset predicate: strictly after (since_ms, since_id) in the same
        // total order the ORDER BY imposes. Equal timestamps are broken by id,
        // which is why a millisecond collision cannot hide a row.
        let sql = format!(
            "SELECT {DIGEST_COLUMNS}
             FROM orchestration_workers AS worker
             JOIN orchestration_runs AS run ON run.id = worker.run_id
             JOIN orchestration_worker_attempts AS attempt
               ON attempt.worker_id = worker.id
              AND attempt.generation = worker.current_generation
             LEFT JOIN conversations AS conversation
               ON conversation.id = attempt.child_conversation_id
              AND conversation.deleted_at IS NULL
             LEFT JOIN worktree_write_leases AS lease
               ON lease.holder_worker_id = worker.id
              AND lease.holder_generation = attempt.generation
             WHERE run.user_id = ?1 AND run.thread_id = ?2
               AND (worker.updated_at_ms > ?3
                    OR (worker.updated_at_ms = ?3 AND worker.id > ?4))
             ORDER BY worker.updated_at_ms ASC, worker.id ASC
             LIMIT ?5"
        );
        let mut statement = guard.prepare(&sql).map_err(db_error)?;
        // One extra row answers `has_more` without a second COUNT query.
        let rows = statement
            .query_map(
                params![user_id, thread_id, since_ms, since_id, limit + 1],
                |row| read_digest(row, now_ms),
            )
            .map_err(db_error)?;
        let mut workers = rows
            .map(|row| row.map_err(db_error))
            .collect::<Result<Vec<_>, _>>()?;

        let has_more = workers.len() as i64 > limit;
        workers.truncate(limit as usize);

        // Queued requests are work the orchestrator asked for that has no
        // worker row yet. Omitting them would make a request it just made look
        // like it vanished. They carry no cursor of their own: they are
        // append-only until they start or cancel, at which point the worker
        // row they become is what the cursor tracks.
        let queued = self.queued_digests(&guard, user_id, thread_id, now_ms)?;

        let cursor = workers
            .last()
            .map(|worker| worker.cursor.clone())
            .unwrap_or_else(|| since.to_string());
        workers.extend(queued);
        Ok(WorkerDigestPage {
            workers,
            cursor,
            has_more,
        })
    }

    fn queued_digests(
        &self,
        guard: &rusqlite::Connection,
        user_id: &str,
        thread_id: &str,
        now_ms: i64,
    ) -> Result<Vec<WorkerDigest>, String> {
        let mut statement = guard
            .prepare(
                "SELECT queue_id, role_id, title, exec_task_id, created_at_ms
                 FROM orchestration_queued_requests
                 WHERE user_id = ?1 AND thread_id = ?2
                 ORDER BY created_at_ms ASC
                 LIMIT ?3",
            )
            .map_err(db_error)?;
        let rows = statement
            .query_map(
                params![user_id, thread_id, WORKER_DIGEST_PAGE_MAX],
                |row| {
                    let queue_id: String = row.get(0)?;
                    let role_id: String = row.get(1)?;
                    let created_at_ms: i64 = row.get(4)?;
                    Ok(WorkerDigest {
                        worker_id: format!("queued_{queue_id}"),
                        exec_task_id: row.get(3)?,
                        role_name: role_id,
                        title: row.get(2)?,
                        liveness: WorkerLiveness::Queued,
                        generation: 0,
                        holds_write_lease: false,
                        pending_mail: 0,
                        queued_for_ms: Some(now_ms.saturating_sub(created_at_ms).max(0)),
                        updated_at_ms: created_at_ms,
                        cursor: encode_cursor(created_at_ms, &queue_id),
                    })
                },
            )
            .map_err(db_error)?;
        rows.map(|row| row.map_err(db_error)).collect()
    }
}

#[cfg(test)]
mod tests;
