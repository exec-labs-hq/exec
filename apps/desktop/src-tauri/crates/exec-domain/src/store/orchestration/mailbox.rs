use super::super::{db_error, Store};
use crate::orchestration::delegation_policy::{
    MAILBOX_RETENTION_AGE_MS, MAILBOX_RETENTION_COUNT, REPORT_MAX_CHARS,
};
use rusqlite::{params, OptionalExtension, Transaction, TransactionBehavior};
pub const MAX_MAILBOX_PAYLOAD_CHARS: usize = REPORT_MAX_CHARS;
const PRUNE_AGE_MS: i64 = MAILBOX_RETENTION_AGE_MS;
const MAX_PER_WORKER: i64 = MAILBOX_RETENTION_COUNT as i64;
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MailboxKind {
    Started,
    Progress,
    Question,
    Report,
    Terminal,
}
impl MailboxKind {
    pub fn parse(value: &str) -> Result<Self, String> {
        match value {
            "started" => Ok(Self::Started),
            "progress" => Ok(Self::Progress),
            "question" => Ok(Self::Question),
            "report" => Ok(Self::Report),
            "terminal" => Ok(Self::Terminal),
            _ => Err("Unknown mailbox kind.".into()),
        }
    }
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Started => "started",
            Self::Progress => "progress",
            Self::Question => "question",
            Self::Report => "report",
            Self::Terminal => "terminal",
        }
    }
}
#[derive(Debug, Clone)]
pub struct MailboxEntry {
    pub entry_id: String,
    pub worker_id: String,
    pub generation: i64,
    pub sequence: i64,
    pub kind: String,
    pub payload_text: String,
    pub created_at_ms: i64,
    pub delivered_at_ms: Option<i64>,
    pub acknowledged_at_ms: Option<i64>,
}
fn truncate_chars(text: &str) -> String {
    if text.chars().count() <= MAX_MAILBOX_PAYLOAD_CHARS {
        text.to_string()
    } else {
        text.chars().take(MAX_MAILBOX_PAYLOAD_CHARS).collect()
    }
}

/// Deterministic idempotency key for one mailbox write.
///
/// Retrying the same logical write (same prefix, worker, generation, and
/// content) returns the original sequence instead of duplicating the entry;
/// different content always keys differently, so no report is ever lost to a
/// length-only collision.
pub fn mailbox_key(prefix: &str, worker_id: &str, generation: i64, text: &str) -> String {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in text.as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x100_0000_01b3);
    }
    format!("{prefix}:{worker_id}:{generation}:{hash:016x}")
}

/// User-visible terminal receipt for a settled attempt.
///
/// The machine reason stays on the attempt row (`failure_code`); the mailbox
/// carries only the short sentence the parent shows.
pub(super) fn terminal_receipt_text(state: &str, failure_code: Option<&str>) -> String {
    match (state, failure_code) {
        ("succeeded", _) => "Worker finished.".to_string(),
        (_, Some("user_stopped")) => "Stopped by you.".to_string(),
        (_, Some("expired")) => "This task did not start before its deadline.".to_string(),
        (_, Some("agent_disabled")) => "This coding agent is disabled in Settings.".to_string(),
        (_, Some("invalid_role")) => "That worker role is no longer available.".to_string(),
        (_, Some("parent_question_timeout")) => {
            "The parent did not answer the worker's question in time.".to_string()
        }
        ("stopped", _) => "Worker stopped.".to_string(),
        _ => "Worker failed.".to_string(),
    }
}
fn read_entry(row: &rusqlite::Row<'_>) -> rusqlite::Result<MailboxEntry> {
    Ok(MailboxEntry {
        entry_id: row.get(0)?,
        worker_id: row.get(1)?,
        generation: row.get(2)?,
        sequence: row.get(3)?,
        kind: row.get(4)?,
        payload_text: row.get(5)?,
        created_at_ms: row.get(6)?,
        delivered_at_ms: row.get(7)?,
        acknowledged_at_ms: row.get(8)?,
    })
}
const COLS: &str = "entry_id, worker_id, generation, sequence, kind, payload_text,
    created_at_ms, delivered_at_ms, acknowledged_at_ms";
impl Store {
    /// Append one message; a repeated idempotency key returns the old sequence.
    pub fn mailbox_append(
        &self,
        worker_id: &str,
        generation: i64,
        kind: &str,
        payload_text: &str,
        idempotency_key: &str,
        now_ms: i64,
    ) -> Result<i64, String> {
        MailboxKind::parse(kind)?;
        if worker_id.is_empty() || idempotency_key.is_empty() || generation < 1 {
            return Err("That mailbox message is incomplete.".into());
        }
        let mut guard = self.lock_connection()?;
        let tx = guard
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let sequence = mailbox_insert_in_transaction(
            &tx,
            worker_id,
            generation,
            kind,
            payload_text,
            idempotency_key,
            now_ms,
        )?;
        tx.commit().map_err(db_error)?;
        Ok(sequence)
    }
    /// List one worker's messages; `generation` fences stale attempts when set.
    ///
    /// An entry leaves the receiver's pending view only after acknowledgement.
    /// `delivered_at_ms` records the first offer for diagnostics, but cannot be
    /// used as the delivery guarantee because a process can die before its
    /// response reaches the reader.
    pub fn mailbox_list(
        &self,
        worker_id: &str,
        generation: Option<i64>,
        include_delivered: bool,
    ) -> Result<Vec<MailboxEntry>, String> {
        let guard = self.lock_connection()?;
        let mut sql = format!("SELECT {COLS} FROM orchestration_mailbox WHERE worker_id=?1");
        if generation.is_some() {
            sql.push_str(" AND generation=?2");
        }
        if !include_delivered {
            sql.push_str(" AND acknowledged_at_ms IS NULL");
        }
        sql.push_str(" ORDER BY generation, sequence");
        let mut statement = guard.prepare(&sql).map_err(db_error)?;
        let rows = match generation {
            Some(g) => statement
                .query_map(params![worker_id, g], read_entry)
                .map_err(db_error)?,
            None => statement
                .query_map(params![worker_id], read_entry)
                .map_err(db_error)?,
        };
        rows.map(|row| row.map_err(db_error)).collect()
    }
    /// List every message of a run, in worker then sequence order.
    pub fn mailbox_list_for_run(
        &self,
        run_id: &str,
        include_delivered: bool,
    ) -> Result<Vec<MailboxEntry>, String> {
        let guard = self.lock_connection()?;
        let mut sql = String::from(
            "SELECT box.entry_id,box.worker_id,box.generation,box.sequence,box.kind,box.payload_text,box.created_at_ms,box.delivered_at_ms,box.acknowledged_at_ms FROM orchestration_mailbox AS box JOIN orchestration_workers AS worker ON worker.id=box.worker_id WHERE worker.run_id=?1",
        );
        if !include_delivered {
            sql.push_str(" AND box.acknowledged_at_ms IS NULL");
        }
        sql.push_str(" ORDER BY box.worker_id,box.generation,box.sequence");
        let mut statement = guard.prepare(&sql).map_err(db_error)?;
        let rows = statement
            .query_map(params![run_id], read_entry)
            .map_err(db_error)?;
        rows.map(|row| row.map_err(db_error)).collect()
    }

    /// Number of entries a parent has not yet acknowledged for this run.
    pub fn mailbox_unacknowledged_count_for_run(&self, run_id: &str) -> Result<i64, String> {
        self.lock_connection()?
            .query_row(
                "SELECT COUNT(*) FROM orchestration_mailbox AS box
                 JOIN orchestration_workers AS worker ON worker.id=box.worker_id
                 WHERE worker.run_id=?1 AND box.acknowledged_at_ms IS NULL",
                params![run_id],
                |row| row.get(0),
            )
            .map_err(db_error)
    }
    /// Read every unacknowledged entry of one run for parent delivery.
    ///
    /// This is deliberately at-least-once. A transaction cannot atomically
    /// commit SQLite state and deliver a process response, so consuming an
    /// entry before acknowledgement creates a permanent-loss crash window.
    /// Callers deduplicate by `entry_id` and acknowledge only after receipt.
    pub fn mailbox_drain_for_run(
        &self,
        run_id: &str,
        now_ms: i64,
    ) -> Result<Vec<MailboxEntry>, String> {
        self.mailbox_drain_for_parent(run_id, i64::MAX, now_ms)
    }

    /// Read a bounded page of unacknowledged run mail for a parent turn.
    ///
    /// A parent turn has a strict context budget.  Limiting at the storage
    /// boundary prevents a large historical run from turning one scheduler
    /// tick into an unbounded SQLite read or an oversized model prompt.  The
    /// caller acknowledges only the returned entries after the turn was
    /// accepted, so later pages remain durably available.
    pub fn mailbox_drain_for_parent(
        &self,
        run_id: &str,
        limit: i64,
        now_ms: i64,
    ) -> Result<Vec<MailboxEntry>, String> {
        let mut guard = self.lock_connection()?;
        let tx = guard
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let entries: Vec<MailboxEntry> = tx
            .prepare(
                "SELECT box.entry_id,box.worker_id,box.generation,box.sequence,box.kind,box.payload_text,box.created_at_ms,box.delivered_at_ms,box.acknowledged_at_ms
                 FROM orchestration_mailbox AS box JOIN orchestration_workers AS worker ON worker.id=box.worker_id
                 WHERE worker.run_id=?1 AND box.acknowledged_at_ms IS NULL
                 ORDER BY box.created_at_ms,box.worker_id,box.generation,box.sequence
                 LIMIT ?2",
            )
            .map_err(db_error)?
            .query_map(params![run_id, limit.max(1)], read_entry)
            .map_err(db_error)?
            .map(|row| row.map_err(db_error))
            .collect::<Result<Vec<_>, _>>()?;
        for entry in &entries {
            tx.execute(
                "UPDATE orchestration_mailbox SET delivered_at_ms=COALESCE(delivered_at_ms, ?4) WHERE worker_id=?1 AND generation=?2 AND sequence=?3",
                params![entry.worker_id, entry.generation, entry.sequence, now_ms],
            )
            .map_err(db_error)?;
        }
        tx.commit().map_err(db_error)?;
        Ok(entries)
    }
    /// Read every unacknowledged entry of one worker generation for delivery.
    pub fn mailbox_drain_for_worker(
        &self,
        worker_id: &str,
        generation: i64,
        now_ms: i64,
    ) -> Result<Vec<MailboxEntry>, String> {
        let mut guard = self.lock_connection()?;
        let tx = guard
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let entries: Vec<MailboxEntry> = tx
            .prepare(
                "SELECT entry_id,worker_id,generation,sequence,kind,payload_text,created_at_ms,delivered_at_ms,acknowledged_at_ms
                 FROM orchestration_mailbox WHERE worker_id=?1 AND generation=?2 AND acknowledged_at_ms IS NULL
                 ORDER BY sequence",
            )
            .map_err(db_error)?
            .query_map(params![worker_id, generation], read_entry)
            .map_err(db_error)?
            .map(|row| row.map_err(db_error))
            .collect::<Result<Vec<_>, _>>()?;
        for entry in &entries {
            tx.execute(
                "UPDATE orchestration_mailbox SET delivered_at_ms=COALESCE(delivered_at_ms, ?4) WHERE worker_id=?1 AND generation=?2 AND sequence=?3",
                params![entry.worker_id, entry.generation, entry.sequence, now_ms],
            )
            .map_err(db_error)?;
        }
        tx.commit().map_err(db_error)?;
        Ok(entries)
    }
    /// Mark one message delivered to the parent; late repeats change nothing.
    pub fn mailbox_mark_delivered(
        &self,
        worker_id: &str,
        generation: i64,
        sequence: i64,
        now_ms: i64,
    ) -> Result<bool, String> {
        let guard = self.lock_connection()?;
        let changed = guard.execute(
            "UPDATE orchestration_mailbox SET delivered_at_ms=?4 WHERE worker_id=?1 AND generation=?2 AND sequence=?3 AND delivered_at_ms IS NULL",
            params![worker_id, generation, sequence, now_ms]).map_err(db_error)?;
        Ok(changed > 0)
    }
    /// Acknowledge one message; late repeats change nothing.
    pub fn mailbox_acknowledge(
        &self,
        worker_id: &str,
        generation: i64,
        sequence: i64,
        now_ms: i64,
    ) -> Result<bool, String> {
        let guard = self.lock_connection()?;
        let changed = guard.execute(
            "UPDATE orchestration_mailbox SET acknowledged_at_ms=?4 WHERE worker_id=?1 AND generation=?2 AND sequence=?3 AND acknowledged_at_ms IS NULL",
            params![worker_id, generation, sequence, now_ms]).map_err(db_error)?;
        Ok(changed > 0)
    }
    /// Acknowledge one stable delivery identity within its worker generation.
    ///
    /// The identity is exposed to the receiver, unlike a local sequence that
    /// can be misunderstood across a worker retry.
    pub fn mailbox_acknowledge_entry(
        &self,
        worker_id: &str,
        generation: i64,
        entry_id: &str,
        now_ms: i64,
    ) -> Result<bool, String> {
        let guard = self.lock_connection()?;
        let changed = guard
            .execute(
                "UPDATE orchestration_mailbox SET acknowledged_at_ms=?4
                 WHERE worker_id=?1 AND generation=?2 AND entry_id=?3
                   AND acknowledged_at_ms IS NULL",
                params![worker_id, generation, entry_id, now_ms],
            )
            .map_err(db_error)?;
        Ok(changed > 0)
    }
    /// Drop aged non-terminal rows and cap each worker to the latest entries.
    pub fn mailbox_prune(&self, now_ms: i64) -> Result<i64, String> {
        let mut guard = self.lock_connection()?;
        let tx = guard
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let cutoff = now_ms.saturating_sub(PRUNE_AGE_MS);
        let mut removed = tx
            .execute(
                "DELETE FROM orchestration_mailbox WHERE kind<>'terminal' AND created_at_ms<?1",
                params![cutoff],
            )
            .map_err(db_error)? as i64;
        removed += tx.execute(
            "DELETE FROM orchestration_mailbox WHERE entry_id IN (SELECT entry_id FROM (SELECT entry_id,ROW_NUMBER() OVER (PARTITION BY worker_id ORDER BY generation DESC,sequence DESC) AS position FROM orchestration_mailbox) WHERE position>?1)",
            params![MAX_PER_WORKER]).map_err(db_error)? as i64;
        tx.commit().map_err(db_error)?;
        Ok(removed)
    }
}

/// Insert one mailbox row inside the caller's transaction.
///
/// Shared by the public append and by the attempt lifecycle, so the
/// `started` and `terminal` receipts are written atomically with the state
/// transition they describe rather than in a later transaction that a crash
/// could skip. Returns the entry sequence.
pub(super) fn mailbox_insert_in_transaction(
    transaction: &Transaction<'_>,
    worker_id: &str,
    generation: i64,
    kind: &str,
    payload_text: &str,
    idempotency_key: &str,
    now_ms: i64,
) -> Result<i64, String> {
    MailboxKind::parse(kind)?;
    if worker_id.is_empty() || idempotency_key.is_empty() || generation < 1 {
        return Err("That mailbox message is incomplete.".into());
    }
    if let Some(sequence) = transaction
        .query_row(
            "SELECT sequence FROM orchestration_mailbox WHERE worker_id=?1 AND generation=?2 AND idempotency_key=?3",
            params![worker_id, generation, idempotency_key],
            |row| row.get(0),
        )
        .optional()
        .map_err(db_error)?
    {
        return Ok(sequence);
    }
    let payload = truncate_chars(payload_text);
    let sequence: i64 = transaction
        .query_row(
            "SELECT COALESCE(MAX(sequence),0)+1 FROM orchestration_mailbox WHERE worker_id=?1 AND generation=?2",
            params![worker_id, generation],
            |row| row.get(0),
        )
        .map_err(db_error)?;
    transaction
        .execute(
            "INSERT OR IGNORE INTO orchestration_mailbox(entry_id,worker_id,generation,sequence,kind,payload_text,idempotency_key,created_at_ms) VALUES(?1,?2,?3,?4,?5,?6,?7,?8)",
            params![uuid::Uuid::new_v4().to_string(), worker_id, generation, sequence, kind, payload, idempotency_key, now_ms],
        )
        .map_err(db_error)?;
    transaction
        .query_row(
            "SELECT sequence FROM orchestration_mailbox WHERE worker_id=?1 AND generation=?2 AND idempotency_key=?3",
            params![worker_id, generation, idempotency_key],
            |row| row.get(0),
        )
        .map_err(db_error)
}
#[cfg(test)]
mod tests {
    use super::*;
    const NOW: i64 = 1_700_000_000_000;
    fn fixture() -> (Store, String) {
        let store = Store::open_in_memory().unwrap();
        store.lock_connection().unwrap().execute_batch(
            "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('user-1','a@e.com',1,1);
             INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at) VALUES('repo-1','user-1','E','local','/tmp/x','main',1,1);
             INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path) VALUES('thread-1','repo-1','user-1','T',1,1,1,'b','/tmp/x');
             INSERT INTO conversations(id,thread_id,user_id,title,harness_id,title_source,created_at,updated_at) VALUES('parent-1','thread-1','user-1','T','codex','generated',1,1);
             INSERT INTO goals(id,user_id,organization_id,repository_id,slug,key,title,origin,created_at_ms,updated_at_ms) VALUES('goal-1','user-1','','repo-1','goal-1','EXE-1','T','chat',1,1);
             INSERT INTO runs(id,goal_id,user_id,organization_id,repository_id,attempt_no,trigger,thread_id,parent_conversation_id,phase,brief_snapshot,max_run_seconds,report_timestamp_ms,created_at_ms,updated_at_ms) VALUES('run-1','goal-1','user-1','','repo-1',1,'chat','thread-1','parent-1','running','Do work.',3600,1,1,1);
             INSERT INTO orchestration_workers(id,run_id,role_id,role_name,planner,mutation_capability,title,task,state,current_generation,created_at_ms,updated_at_ms) VALUES('worker-1','run-1','r','Tester',0,'read_only','T','Do work.','active',1,1,1);").unwrap();
        (store, "worker-1".to_string())
    }
    #[test]
    fn append_is_idempotent_and_ordered() {
        let (store, w) = fixture();
        let first = store
            .mailbox_append(&w, 1, "started", "hello", "key-1", NOW)
            .unwrap();
        let repeat = store
            .mailbox_append(&w, 1, "started", "changed", "key-1", NOW + 1)
            .unwrap();
        assert_eq!((first, repeat), (1, 1));
        store
            .mailbox_append(&w, 1, "progress", "half", "key-2", NOW + 2)
            .unwrap();
        let entries = store.mailbox_list(&w, Some(1), true).unwrap();
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0].payload_text, "hello");
        assert_eq!(entries[1].sequence, 2);
        assert!(store.mailbox_list(&w, Some(2), true).unwrap().is_empty());
    }
    #[test]
    fn prune_keeps_terminal_but_drops_old_progress() {
        let (store, w) = fixture();
        let old = NOW - 49 * 3_600_000;
        store
            .mailbox_append(&w, 1, "progress", "stale", "old-progress", old)
            .unwrap();
        store
            .mailbox_append(&w, 1, "terminal", "final", "old-terminal", old)
            .unwrap();
        assert!(store.mailbox_append(&w, 1, "bogus", "x", "k", NOW).is_err());
        let long = "y".repeat(5000);
        store
            .mailbox_append(&w, 1, "report", &long, "long", NOW)
            .unwrap();
        let entries = store.mailbox_list(&w, Some(1), true).unwrap();
        assert_eq!(
            entries
                .iter()
                .find(|e| e.kind == "report")
                .unwrap()
                .payload_text
                .len(),
            4000
        );
        assert!(store.mailbox_mark_delivered(&w, 1, 1, NOW).unwrap());
        assert_eq!(store.mailbox_list(&w, Some(1), false).unwrap().len(), 3);
        assert!(store.mailbox_acknowledge(&w, 1, 1, NOW).unwrap());
        assert_eq!(store.mailbox_list(&w, Some(1), false).unwrap().len(), 2);
        assert_eq!(store.mailbox_prune(NOW).unwrap(), 1);
        let kinds: Vec<String> = store
            .mailbox_list(&w, Some(1), true)
            .unwrap()
            .into_iter()
            .map(|e| e.kind)
            .collect();
        assert!(kinds.contains(&"terminal".to_string()));
        assert!(!kinds.contains(&"progress".to_string()));
        assert_eq!(store.mailbox_list_for_run("run-1", true).unwrap().len(), 2);
    }
    #[test]
    fn drain_replays_each_entry_until_acknowledged() {
        let (store, w) = fixture();
        store
            .mailbox_append(&w, 1, "started", "Worker started.", "started-key", NOW)
            .unwrap();
        store
            .mailbox_append(&w, 1, "report", "done", "report-key", NOW + 1)
            .unwrap();
        let first = store.mailbox_drain_for_run("run-1", NOW + 2).unwrap();
        assert_eq!(first.len(), 2);
        assert_eq!(first[0].kind, "started");
        // A re-entrant drain finds nothing new: no respin loop.
        // A process can die after this transaction commits but before the
        // caller receives its response. The next reader must receive the same
        // entry identities rather than silently losing the worker report.
        let replay = store.mailbox_drain_for_run("run-1", NOW + 3).unwrap();
        assert_eq!(
            replay
                .iter()
                .map(|entry| &entry.entry_id)
                .collect::<Vec<_>>(),
            first
                .iter()
                .map(|entry| &entry.entry_id)
                .collect::<Vec<_>>(),
        );
        for entry in &first {
            assert!(store
                .mailbox_acknowledge_entry(
                    &entry.worker_id,
                    entry.generation,
                    &entry.entry_id,
                    NOW + 4
                )
                .unwrap());
        }
        assert!(store
            .mailbox_drain_for_run("run-1", NOW + 5)
            .unwrap()
            .is_empty());
        assert!(store.mailbox_list(&w, Some(1), false).unwrap().is_empty());
        // Content-addressed keys never collide on length alone.
        assert_ne!(
            mailbox_key("report", &w, 1, "abcd"),
            mailbox_key("report", &w, 1, "wxyz")
        );
        assert_eq!(
            mailbox_key("report", &w, 1, "same"),
            mailbox_key("report", &w, 1, "same")
        );
    }
}
