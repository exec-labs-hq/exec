//! Delegation idempotency and the unbounded capacity queue.
//!
//! A start refused only for lack of capacity waits here instead of failing
//! the parent: one row per request, and one drain that revalidates the full
//! gate before launching. A duplicate idempotency key returns the worker it
//! already created.
//!
//! The queue has no length limit and no expiry clock. Both were removed
//! deliberately. How much work needs is a property of the request, not a
//! resource the queue should ration - only concurrency is rationed, at
//! admission. And a request stops waiting because something made it
//! unstartable, never because time passed: a long-running request may legitimately
//! keep work queued for days.

use rusqlite::{params, OptionalExtension, TransactionBehavior};

use super::super::child_gate::{live_parent_run, loop_parent};
use super::super::{db_error, Store};
use super::admission_support::{
    count_active_mutation_workers, count_active_workers, count_active_workers_in_run,
};
use super::receipts::terminal_receipt_text;
use super::receipts::{mark_receipt_queued, settle_receipt_for_queue};
use super::types::{machine_active_workers_ceiling, AdmissionLimits};
use crate::orchestration::types::WorkerRole;

/// One waiting start request. The run does not exist yet: admission creates
/// it at drain, so a queued request can never strand a half-admitted worker.
#[derive(Clone, Debug)]
pub struct QueuedRequest {
    pub queue_id: String,
    pub user_id: String,
    pub thread_id: String,
    pub parent_conversation_id: Option<String>,
    pub parent_run_id: Option<String>,
    pub role_id: String,
    pub task: String,
    pub title: String,
    pub requested_agent_id: Option<String>,
    pub idempotency_key: Option<String>,
    /// Durable direct-parent placement retained across capacity queueing.
    pub parent_worker_id: Option<String>,
    /// Present exactly when [`Self::parent_worker_id`] is present.
    pub tree_role: Option<WorkerRole>,
    pub created_at_ms: i64,
}

impl QueuedRequest {
    /// How long this request has been waiting. Reporting only: nothing in the
    /// start path consults it.
    pub fn age_ms(&self, now_ms: i64) -> i64 {
        now_ms.saturating_sub(self.created_at_ms).max(0)
    }
}

/// One request to park a capacity-refused start.
///
/// A struct rather than a long argument list: every field is a string or an
/// option of one, and positional arguments of the same type are exactly how
/// a caller silently swaps two of them.
#[derive(Clone, Copy, Debug)]
pub struct QueueEnqueue<'a> {
    pub user_id: &'a str,
    pub thread_id: &'a str,
    pub parent_conversation_id: &'a str,
    pub role_id: &'a str,
    pub task: &'a str,
    pub title: &'a str,
    pub requested_agent_id: Option<&'a str>,
    pub idempotency_key: Option<&'a str>,
    pub delegation_receipt_id: Option<&'a str>,
    /// File-control starts retain their direct durable parent while queued.
    pub parent_worker_id: Option<&'a str>,
    pub tree_role: Option<WorkerRole>,
    pub now_ms: i64,
}

fn read_queued(row: &rusqlite::Row<'_>) -> rusqlite::Result<QueuedRequest> {
    Ok(QueuedRequest {
        queue_id: row.get(0)?,
        user_id: row.get(1)?,
        thread_id: row.get(2)?,
        parent_conversation_id: row.get(3)?,
        role_id: row.get(4)?,
        task: row.get(5)?,
        title: row.get(6)?,
        requested_agent_id: row.get(7)?,
        idempotency_key: row.get(8)?,
        parent_worker_id: row.get(9)?,
        tree_role: row
            .get::<_, Option<String>>(10)?
            .map(|value| {
                WorkerRole::parse(&value).ok_or_else(|| {
                    rusqlite::Error::InvalidColumnType(
                        10,
                        "tree_role".to_string(),
                        rusqlite::types::Type::Text,
                    )
                })
            })
            .transpose()?,
        created_at_ms: row.get(11)?,
        parent_run_id: row.get(12)?,
    })
}

const QUEUED_COLS: &str = "queue_id,user_id,thread_id,parent_conversation_id,role_id,task,title,requested_agent_id,idempotency_key,parent_worker_id,tree_role,created_at_ms,parent_run_id";

impl Store {
    /// The worker a start key already created, if any.
    pub fn idempotency_lookup(&self, idempotency_key: &str) -> Result<Option<String>, String> {
        self.lock_connection()?
            .query_row(
                "SELECT worker_id FROM orchestration_idempotency WHERE idempotency_key = ?1",
                params![idempotency_key],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_error)
    }

    /// Record which worker a start key created.
    ///
    /// A concurrent duplicate wins the insert and reports the worker the
    /// other request created, so two identical starts still yield one worker.
    pub fn idempotency_claim(
        &self,
        idempotency_key: &str,
        worker_id: &str,
        now_ms: i64,
    ) -> Result<Option<String>, String> {
        let guard = self.lock_connection()?;
        let changed = guard
            .execute(
                "INSERT INTO orchestration_idempotency(idempotency_key, worker_id, created_at_ms)
                 VALUES(?1, ?2, ?3) ON CONFLICT(idempotency_key) DO NOTHING",
                params![idempotency_key, worker_id, now_ms],
            )
            .map_err(db_error)?;
        if changed > 0 {
            return Ok(None);
        }
        guard
            .query_row(
                "SELECT worker_id FROM orchestration_idempotency WHERE idempotency_key = ?1",
                params![idempotency_key],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_error)
    }

    /// Whether capacity currently allows one more worker of this kind.
    ///
    /// Deliberately the same three counts, in the same order, that
    /// `admit_worker` enforces. The drain must never believe a row can start
    /// when admission would refuse it, or the queue busy-loops against a gate
    /// it cannot pass. Any bound added to admission belongs here too.
    pub fn queue_capacity_ok(
        &self,
        user_id: &str,
        thread_id: &str,
        mutating: bool,
        limits: AdmissionLimits,
    ) -> Result<bool, String> {
        let limits = limits.clamped();
        let guard = self.lock_connection()?;
        if count_active_workers(&guard, user_id)? >= machine_active_workers_ceiling() {
            return Ok(false);
        }
        if count_active_workers_in_run(&guard, user_id, thread_id)? >= limits.max_active_workers {
            return Ok(false);
        }
        if mutating
            && count_active_mutation_workers(&guard, user_id, thread_id)?
                >= limits.max_active_mutation_workers
        {
            return Ok(false);
        }
        Ok(true)
    }

    /// Park a capacity-refused start request.
    ///
    /// The row waits until capacity frees or a cause cancels it. A repeated
    /// key returns the waiting row instead of queueing twice.
    pub fn queue_enqueue(&self, request: &QueueEnqueue<'_>) -> Result<String, String> {
        if request.task.trim().is_empty()
            || request.parent_worker_id.is_some() != request.tree_role.is_some()
            || request
                .parent_worker_id
                .is_some_and(|parent| parent.trim().is_empty())
        {
            return Err("That task cannot be delegated as one message.".into());
        }
        let mut guard = self.lock_connection()?;
        let tx = guard
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        if let Some(key) = request.idempotency_key.filter(|key| !key.is_empty()) {
            if let Some(queue_id) = tx
                .query_row(
                    "SELECT queue_id FROM orchestration_queued_requests WHERE idempotency_key = ?1",
                    params![key],
                    |row| row.get(0),
                )
                .optional()
                .map_err(db_error)?
            {
                tx.commit().map_err(db_error)?;
                return Ok(queue_id);
            }
        }
        if loop_parent(&tx, request.parent_conversation_id)?.is_some_and(|parent| !parent.open) {
            return Err("This Loop Run has finished, so it cannot start more work.".into());
        }
        let parent_run_id = live_parent_run(&tx, request.parent_conversation_id)?;
        let queue_id = format!("queue_{}", uuid::Uuid::new_v4());
        tx.execute(
            "INSERT INTO orchestration_queued_requests(queue_id,user_id,thread_id,parent_conversation_id,role_id,task,title,requested_agent_id,idempotency_key,parent_worker_id,tree_role,created_at_ms,parent_run_id)
             VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13)",
            params![
                queue_id,
                request.user_id,
                request.thread_id,
                request.parent_conversation_id,
                request.role_id,
                request.task,
                request.title,
                request.requested_agent_id,
                request.idempotency_key.filter(|key| !key.is_empty()),
                request.parent_worker_id,
                request.tree_role.map(WorkerRole::as_str),
                request.now_ms,
                parent_run_id,
            ],
        )
        .map_err(db_error)?;
        if let Some(receipt_id) = request.delegation_receipt_id {
            mark_receipt_queued(&tx, receipt_id, &queue_id, request.now_ms)?;
        }
        tx.commit().map_err(db_error)?;
        Ok(queue_id)
    }

    /// Waiting requests in drain order, oldest first.
    pub fn queue_due(&self, limit: i64) -> Result<Vec<QueuedRequest>, String> {
        let guard = self.lock_connection()?;
        let sql = format!(
            "SELECT {QUEUED_COLS} FROM orchestration_queued_requests ORDER BY created_at_ms LIMIT ?1"
        );
        let mut statement = guard.prepare(&sql).map_err(db_error)?;
        let rows = statement
            .query_map([limit], read_queued)
            .map_err(db_error)?;
        rows.map(|row| row.map_err(db_error)).collect()
    }

    /// Drop one waiting request without starting it.
    pub fn queue_remove(&self, queue_id: &str) -> Result<bool, String> {
        let changed = self
            .lock_connection()?
            .execute(
                "DELETE FROM orchestration_queued_requests WHERE queue_id = ?1",
                params![queue_id],
            )
            .map_err(db_error)?;
        Ok(changed > 0)
    }

    /// Cancel every waiting request on one thread, with a stated cause.
    ///
    /// Used when the thing the requests were waiting for has gone away, such
    /// as a stopped run. Each cancelled request becomes a real failed worker
    /// on its parent run carrying `failure_code`, so the parent sees one
    /// durable outcome per request instead of silence. Returns the worker ids.
    pub fn cancel_queued_requests_for_thread(
        &self,
        user_id: &str,
        thread_id: &str,
        failure_code: &str,
        role_name_for: &dyn Fn(&str) -> Option<String>,
        now_ms: i64,
    ) -> Result<Vec<String>, String> {
        let mut guard = self.lock_connection()?;
        let tx = guard
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let doomed: Vec<QueuedRequest> = {
            let sql = format!(
                "SELECT {QUEUED_COLS} FROM orchestration_queued_requests
                 WHERE user_id = ?1 AND thread_id = ?2 ORDER BY created_at_ms"
            );
            let mut select = tx.prepare(&sql).map_err(db_error)?;
            let rows = select
                .query_map(params![user_id, thread_id], read_queued)
                .map_err(db_error)?;
            rows.map(|row| row.map_err(db_error))
                .collect::<Result<Vec<_>, _>>()?
        };
        let mut cancelled = Vec::new();
        for request in &doomed {
            cancelled.push(cancel_row_in_transaction(
                &tx,
                request,
                failure_code,
                role_name_for,
                now_ms,
            )?);
        }
        tx.commit().map_err(db_error)?;
        Ok(cancelled)
    }

    /// Cancel one waiting request that can never launch.
    ///
    /// Used when the drain finds a permanent cause, such as the role being
    /// deleted: the request waits for nothing, so it becomes a terminal
    /// worker now with the reason the parent needs in order to recover.
    pub fn cancel_queued_row(
        &self,
        queue_id: &str,
        failure_code: &str,
        role_name_for: &dyn Fn(&str) -> Option<String>,
        now_ms: i64,
    ) -> Result<Option<String>, String> {
        let mut guard = self.lock_connection()?;
        let tx = guard
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let request: Option<QueuedRequest> = {
            let sql = format!(
                "SELECT {QUEUED_COLS} FROM orchestration_queued_requests WHERE queue_id = ?1"
            );
            let mut select = tx.prepare(&sql).map_err(db_error)?;
            select
                .query_row([queue_id], read_queued)
                .optional()
                .map_err(db_error)?
        };
        let Some(request) = request else {
            tx.commit().map_err(db_error)?;
            return Ok(None);
        };
        let worker_id =
            cancel_row_in_transaction(&tx, &request, failure_code, role_name_for, now_ms)?;
        tx.commit().map_err(db_error)?;
        Ok(Some(worker_id))
    }
}

/// Insert the failed worker, failed attempt, and terminal receipt for one
/// queue row the drain settled, and delete the row. Runs inside the
/// caller's transaction so the cancellation is atomic with its own cleanup.
fn cancel_row_in_transaction(
    tx: &rusqlite::Transaction<'_>,
    request: &QueuedRequest,
    failure_code: &str,
    role_name_for: &dyn Fn(&str) -> Option<String>,
    now_ms: i64,
) -> Result<String, String> {
    let run_id = match &request.parent_run_id {
        Some(id) => id.clone(),
        None => {
            super::admission_support::ensure_active_run(
                tx,
                &request.user_id,
                &request.thread_id,
                request
                    .parent_conversation_id
                    .as_deref()
                    .ok_or("That queued parent is unavailable.")?,
                &request.task,
                now_ms,
            )?
            .id
        }
    };
    let worker_id = format!("worker_{}", uuid::Uuid::new_v4());
    let role_name = role_name_for(&request.role_id).unwrap_or_else(|| "Worker".to_string());
    tx.execute(
        "INSERT INTO orchestration_workers(id,run_id,parent_worker_id,role,role_id,role_name,planner,mutation_capability,title,task,state,current_generation,created_at_ms,updated_at_ms)
         VALUES(?1,?2,?3,?4,?5,?6,0,'read_only',?7,?8,'failed',1,?9,?9)",
        params![
            worker_id,
            run_id,
            request.parent_worker_id,
            request.tree_role.unwrap_or(WorkerRole::Worker).as_str(),
            request.role_id,
            role_name,
            request.title,
            request.task,
            now_ms
        ],
    )
    .map_err(db_error)?;
    tx.execute(
        "INSERT INTO orchestration_worker_attempts(worker_id,generation,candidate_position,interface_mode,harness_id,model_id,state,failure_code,may_have_mutated,started_at_ms,ended_at_ms)
         VALUES(?1,1,0,'managed','unresolved',NULL,'failed',?2,0,?3,?3)",
        params![worker_id, failure_code, now_ms],
    )
    .map_err(db_error)?;
    super::admission_support::record_observation(
        tx,
        &worker_id,
        1,
        now_ms,
        "settled",
        None,
        Some(failure_code),
    )?;
    settle_receipt_for_queue(
        tx,
        &request.queue_id,
        Some(&worker_id),
        failure_code,
        &terminal_receipt_text("failed", Some(failure_code)),
        now_ms,
    )?;
    tx.execute(
        "DELETE FROM orchestration_queued_requests WHERE queue_id = ?1",
        params![request.queue_id],
    )
    .map_err(db_error)?;
    Ok(worker_id)
}

#[cfg(test)]
mod tests;
