//! Delegation idempotency and the bounded capacity queue.
//!
//! A start refused only for lack of capacity waits here instead of failing
//! the parent: one row per request, one wall-clock deadline, one drain that
//! revalidates the full gate before launching. A duplicate idempotency key
//! returns the worker it already created.

use rusqlite::{OptionalExtension, TransactionBehavior, params};

use super::super::{Store, db_error};
use super::admission_support::{count_active_mutation_workers, count_active_workers};
use super::mailbox::{mailbox_insert_in_transaction, mailbox_key};
use super::receipts::{mark_receipt_queued, settle_receipt_for_queue};
use super::types::AdmissionLimits;
use crate::orchestration::delegation_policy::QUEUE_DEADLINE_MS;

/// One waiting start request. The run does not exist yet: admission creates
/// it at drain, so a queued request can never strand a half-admitted worker.
#[derive(Clone, Debug)]
pub struct QueuedRequest {
    pub queue_id: String,
    pub user_id: String,
    pub thread_id: String,
    pub parent_conversation_id: String,
    pub role_id: String,
    pub task: String,
    pub title: String,
    pub requested_agent_id: Option<String>,
    pub idempotency_key: Option<String>,
    pub deadline_ms: i64,
    pub created_at_ms: i64,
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
        deadline_ms: row.get(9)?,
        created_at_ms: row.get(10)?,
    })
}

const QUEUED_COLS: &str = "queue_id,user_id,thread_id,parent_conversation_id,role_id,task,title,requested_agent_id,idempotency_key,deadline_ms,created_at_ms";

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
    /// This is the same count admission enforces; the drain consults it
    /// through the shared predicate rather than inventing its own rule.
    pub fn queue_capacity_ok(
        &self,
        user_id: &str,
        mutating: bool,
        limits: AdmissionLimits,
    ) -> Result<bool, String> {
        let limits = limits.clamped();
        let guard = self.lock_connection()?;
        if count_active_workers(&guard, user_id)? >= limits.max_active_workers {
            return Ok(false);
        }
        if mutating
            && count_active_mutation_workers(&guard, user_id)? >= limits.max_active_mutation_workers
        {
            return Ok(false);
        }
        Ok(true)
    }

    /// Park a capacity-refused start request with a wall-clock deadline.
    ///
    /// A repeated key returns the waiting row instead of queueing twice.
    #[allow(clippy::too_many_arguments)]
    pub fn queue_enqueue(
        &self,
        user_id: &str,
        thread_id: &str,
        parent_conversation_id: &str,
        role_id: &str,
        task: &str,
        title: &str,
        requested_agent_id: Option<&str>,
        idempotency_key: Option<&str>,
        delegation_receipt_id: Option<&str>,
        now_ms: i64,
    ) -> Result<String, String> {
        if task.trim().is_empty() {
            return Err("That task cannot be delegated as one message.".into());
        }
        let mut guard = self.lock_connection()?;
        let tx = guard
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        if let Some(key) = idempotency_key.filter(|key| !key.is_empty()) {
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
        let queue_id = format!("queue_{}", uuid::Uuid::new_v4());
        tx.execute(
            "INSERT INTO orchestration_queued_requests(queue_id,user_id,thread_id,parent_conversation_id,role_id,task,title,requested_agent_id,idempotency_key,deadline_ms,created_at_ms)
             VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11)",
            params![
                queue_id,
                user_id,
                thread_id,
                parent_conversation_id,
                role_id,
                task,
                title,
                requested_agent_id,
                idempotency_key.filter(|key| !key.is_empty()),
                now_ms.saturating_add(QUEUE_DEADLINE_MS),
                now_ms,
            ],
        )
        .map_err(db_error)?;
        if let Some(receipt_id) = delegation_receipt_id {
            mark_receipt_queued(&tx, receipt_id, &queue_id, now_ms)?;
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

    /// Re-anchor elapsed deadlines after a downtime, before the first drain.
    ///
    /// Every queued worker whose deadline passed while the daemon was down
    /// gets a fresh full window from the live clock, so a restart never
    /// mass-expires the backlog it is supposed to recover.
    pub fn reanchor_queue_deadlines(&self, now_ms: i64) -> Result<i64, String> {
        let changed = self
            .lock_connection()?
            .execute(
                "UPDATE orchestration_queued_requests SET deadline_ms = ?1 WHERE deadline_ms < ?2",
                params![now_ms.saturating_add(QUEUE_DEADLINE_MS), now_ms],
            )
            .map_err(db_error)?;
        Ok(changed as i64)
    }

    /// Settle overdue requests as expired workers with a terminal receipt.
    ///
    /// Each expired request becomes a real failed worker on its parent run,
    /// so the parent sees one durable `expired` outcome per request instead
    /// of silence. Returns the expired worker ids.
    pub fn queue_expire_overdue(
        &self,
        user_id: &str,
        role_name_for: &dyn Fn(&str) -> Option<String>,
        now_ms: i64,
    ) -> Result<Vec<String>, String> {
        let mut guard = self.lock_connection()?;
        let tx = guard
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let overdue: Vec<QueuedRequest> = {
            let sql = format!(
                "SELECT {QUEUED_COLS} FROM orchestration_queued_requests WHERE deadline_ms < ?1 ORDER BY created_at_ms"
            );
            let mut select = tx.prepare(&sql).map_err(db_error)?;
            let rows = select.query_map([now_ms], read_queued).map_err(db_error)?;
            rows.map(|row| row.map_err(db_error))
                .collect::<Result<Vec<_>, _>>()?
        };
        let mut expired = Vec::new();
        for request in &overdue {
            if request.user_id != user_id {
                continue;
            }
            expired.push(expire_row_in_transaction(
                &tx,
                request,
                "expired",
                role_name_for,
                now_ms,
            )?);
        }
        tx.commit().map_err(db_error)?;
        Ok(expired)
    }

    /// Settle one waiting request that can never launch.
    ///
    /// Used when the drain finds the role gone: the request waits for
    /// nothing, so it becomes a terminal worker now with the reason the
    /// parent needs to recover.
    pub fn expire_queued_row(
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
            expire_row_in_transaction(&tx, &request, failure_code, role_name_for, now_ms)?;
        tx.commit().map_err(db_error)?;
        Ok(Some(worker_id))
    }
}

/// Insert the failed worker, failed attempt, and terminal receipt for one
/// queue row the drain settled, and delete the row. Runs inside the
/// caller's transaction so the expiry is atomic with its own cleanup.
fn expire_row_in_transaction(
    tx: &rusqlite::Transaction<'_>,
    request: &QueuedRequest,
    failure_code: &str,
    role_name_for: &dyn Fn(&str) -> Option<String>,
    now_ms: i64,
) -> Result<String, String> {
    let run_id = super::admission_support::ensure_active_run(
        tx,
        &request.user_id,
        &request.thread_id,
        &request.parent_conversation_id,
        now_ms,
    )?;
    let worker_id = format!("worker_{}", uuid::Uuid::new_v4());
    let role_name = role_name_for(&request.role_id).unwrap_or_else(|| "Worker".to_string());
    tx.execute(
        "INSERT INTO orchestration_workers(id,run_id,role_id,role_name,planner,mutation_capability,title,task,state,current_generation,created_at_ms,updated_at_ms)
         VALUES(?1,?2,?3,?4,0,'read_only',?5,?6,'failed',1,?7,?7)",
        params![worker_id, run_id, request.role_id, role_name, request.title, request.task, now_ms],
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
    mailbox_insert_in_transaction(
        tx,
        &worker_id,
        1,
        "terminal",
        &super::mailbox::terminal_receipt_text("failed", Some(failure_code)),
        &mailbox_key("terminal", &worker_id, 1, failure_code),
        now_ms,
    )?;
    settle_receipt_for_queue(
        tx,
        &request.queue_id,
        Some(&worker_id),
        failure_code,
        &super::mailbox::terminal_receipt_text("failed", Some(failure_code)),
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
mod tests {
    use super::*;
    use crate::orchestration::delegation_policy::QUEUE_DEADLINE_MS;

    const NOW: i64 = 1_700_000_000_000;

    fn fixture() -> Store {
        let store = Store::open_in_memory().unwrap();
        store
            .lock_connection()
            .unwrap()
            .execute_batch(
                "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('user-1','a@e.com',1,1);
                 INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at) VALUES('repo-1','user-1','E','local','/tmp/x','main',1,1);
                 INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path) VALUES('thread-1','repo-1','user-1','T',1,1,1,'b','/tmp/x');
                 INSERT INTO conversations(id,thread_id,user_id,title,harness_id,title_source,created_at,updated_at) VALUES('parent-1','thread-1','user-1','T','codex','generated',1,1);",
            )
            .unwrap();
        store
    }

    fn enqueue(store: &Store, key: Option<&str>, now: i64) -> String {
        store
            .queue_enqueue(
                "user-1",
                "thread-1",
                "parent-1",
                "builtin_reviewer",
                "Inspect.",
                "Inspect",
                None,
                key,
                None,
                now,
            )
            .unwrap()
    }

    #[test]
    fn duplicate_start_key_returns_one_worker() {
        let store = fixture();
        // Idempotency references the worker it created, so seed one.
        store
            .lock_connection()
            .unwrap()
            .execute_batch(
                "INSERT INTO orchestration_runs(id,user_id,thread_id,parent_conversation_id,state,created_at_ms,updated_at_ms) VALUES('run-1','user-1','thread-1','parent-1','active',1,1);
                 INSERT INTO orchestration_workers(id,run_id,role_id,role_name,planner,mutation_capability,title,task,state,current_generation,created_at_ms,updated_at_ms) VALUES('worker-a','run-1','r','R',0,'read_only','T','Do work.','active',1,1,1);",
            )
            .unwrap();
        assert!(store.idempotency_lookup("key-1").unwrap().is_none());
        assert!(
            store
                .idempotency_claim("key-1", "worker-a", NOW)
                .unwrap()
                .is_none()
        );
        assert_eq!(
            store.idempotency_lookup("key-1").unwrap().as_deref(),
            Some("worker-a")
        );
        // A concurrent duplicate reports the winner instead of starting again.
        assert_eq!(
            store
                .idempotency_claim("key-1", "worker-b", NOW)
                .unwrap()
                .as_deref(),
            Some("worker-a")
        );
    }

    #[test]
    fn duplicate_enqueue_key_returns_one_row() {
        let store = fixture();
        let first = enqueue(&store, Some("start-1"), NOW);
        assert_eq!(enqueue(&store, Some("start-1"), NOW + 1), first);
        assert_eq!(store.queue_due(10).unwrap().len(), 1);
        assert!(store.queue_remove(&first).unwrap());
        assert!(store.queue_due(10).unwrap().is_empty());
    }

    #[test]
    fn reanchor_renews_elapsed_deadlines_before_first_drain() {
        let store = fixture();
        enqueue(&store, None, NOW);
        // Simulate a long downtime: the deadline elapsed while down.
        let stale = NOW + QUEUE_DEADLINE_MS + 1;
        assert_eq!(store.reanchor_queue_deadlines(stale).unwrap(), 1);
        let rows = store.queue_due(10).unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].deadline_ms, stale + QUEUE_DEADLINE_MS);
        // Nothing overdue after renewal: no mass-expiry of the backlog.
        assert!(
            store
                .queue_expire_overdue("user-1", &|_| None, stale)
                .unwrap()
                .is_empty()
        );
    }

    #[test]
    fn overdue_request_becomes_an_expired_worker_with_receipt() {
        let store = fixture();
        enqueue(&store, None, NOW);
        let expired = store
            .queue_expire_overdue(
                "user-1",
                &|_| Some("Reviewer".to_string()),
                NOW + QUEUE_DEADLINE_MS + 1,
            )
            .unwrap();
        assert_eq!(expired.len(), 1);
        assert!(store.queue_due(10).unwrap().is_empty());
        let scope = store
            .worker_scope("user-1", &expired[0])
            .unwrap()
            .expect("expired worker");
        assert_eq!(scope.attempt_state, "failed");
        let entries = store.mailbox_list(&expired[0], Some(1), true).unwrap();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].kind, "terminal");
        assert!(entries[0].payload_text.contains("deadline"));
    }

    #[test]
    fn queued_delegation_receipt_tracks_the_same_request_until_settlement() {
        let store = fixture();
        let receipt = store
            .create_delegation_receipt(&super::super::types::DelegationReceiptRequest {
                user_id: "user-1",
                thread_id: "thread-1",
                parent_conversation_id: "parent-1",
                role_id: "builtin_reviewer",
                idempotency_key: Some("queue-receipt"),
                now_ms: NOW,
            })
            .unwrap()
            .receipt;
        let queue_id = store
            .queue_enqueue(
                "user-1",
                "thread-1",
                "parent-1",
                "builtin_reviewer",
                "Inspect.",
                "Inspect",
                None,
                Some("queue-receipt"),
                Some(&receipt.id),
                NOW,
            )
            .unwrap();
        let queued = store
            .thread_orchestration("user-1", "thread-1", NOW)
            .unwrap()
            .unwrap();
        assert_eq!(
            queued.receipts[0].state,
            super::super::types::DelegationReceiptState::Queued
        );
        assert_eq!(
            queued.receipts[0].queue_id.as_deref(),
            Some(queue_id.as_str())
        );

        store
            .queue_expire_overdue(
                "user-1",
                &|_| Some("Reviewer".to_string()),
                NOW + QUEUE_DEADLINE_MS + 1,
            )
            .unwrap();
        let settled = store
            .thread_orchestration("user-1", "thread-1", NOW)
            .unwrap()
            .unwrap();
        assert_eq!(
            settled.receipts[0].state,
            super::super::types::DelegationReceiptState::Settled
        );
        assert!(settled.receipts[0].worker_id.is_some());
    }

    #[test]
    fn capacity_gate_uses_the_shared_admission_counts() {
        let store = fixture();
        let limits = AdmissionLimits {
            max_active_workers: 1,
            max_active_mutation_workers: 1,
            delegation_enabled: true,
        };
        assert!(store.queue_capacity_ok("user-1", false, limits).unwrap());
    }
}
