//! Managed event outbox queries and lifecycle for memory ingestion.

use rusqlite::params;

use super::ledger::LedgerError;
use super::Store;

/// A terminal managed-turn signal that asks memoryd to accelerate curation only
/// when its project-scoped trajectory identity is unambiguous.
pub const MEMORY_OUTBOX_COMPLETION_HINT: &str = "completion_hint";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MemoryOutboxRecord {
    pub id: String,
    pub harness_id: String,
    pub native_session_id: String,
    pub project_id: Option<String>,
    pub event_kind: String,
    pub payload_json: String,
    pub enqueued_at: i64,
    pub status: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MemoryRepositoryScope {
    pub legacy_id: String,
    pub path: String,
    pub deleted: bool,
}

impl Store {
    /// Repository paths let the daemon reconcile pre-canonical Memory UUIDs.
    pub fn memory_repository_scopes(&self) -> Result<Vec<MemoryRepositoryScope>, LedgerError> {
        let guard = self.lock_connection().map_err(LedgerError::Database)?;
        let mut statement = guard.prepare(
            "SELECT id, path, deleted_at IS NOT NULL FROM repositories WHERE path <> '' ORDER BY id",
        )?;
        let scopes = statement
            .query_map([], |row| {
                Ok(MemoryRepositoryScope {
                    legacy_id: row.get(0)?,
                    path: row.get(1)?,
                    deleted: row.get(2)?,
                })
            })?
            .collect::<Result<Vec<_>, _>>()
            .map_err(LedgerError::from)?;
        Ok(scopes)
    }

    /// Enqueues one record into the memory ingest outbox.
    pub fn enqueue_memory_outbox(&self, record: &MemoryOutboxRecord) -> Result<(), LedgerError> {
        let guard = self.lock_connection().map_err(LedgerError::Database)?;
        guard.execute(
            "INSERT OR IGNORE INTO memory_ingest_outbox \
             (id, harness_id, native_session_id, project_id, event_kind, payload_json, enqueued_at, status) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![
                record.id,
                record.harness_id,
                record.native_session_id,
                record.project_id,
                record.event_kind,
                record.payload_json,
                record.enqueued_at,
                record.status,
            ],
        )?;
        Ok(())
    }

    /// Pauses (`enabled == false`) or resumes capture into the memory ingest outbox for this store.
    ///
    /// While paused, every insert into `memory_ingest_outbox` is silently skipped, whichever code path
    /// makes it, so a deployment that cannot consume the outbox (Open-Source Mode without a provider
    /// key) does not grow its database without bound. Rows already queued stay and drain on resume;
    /// events that arrive while paused are not replayed. The switch is a per-connection TEMP trigger, so
    /// it never touches the persistent schema, is scoped to this store, and a store that never calls
    /// this keeps the default (capture on) with no trigger at all.
    pub fn set_memory_outbox_capture(&self, enabled: bool) -> Result<(), LedgerError> {
        let guard = self.lock_connection().map_err(LedgerError::Database)?;
        guard.execute_batch(
            "CREATE TEMP TABLE IF NOT EXISTS memory_outbox_capture(paused INTEGER NOT NULL);
             CREATE TEMP TRIGGER IF NOT EXISTS memory_outbox_capture_pause
             BEFORE INSERT ON main.memory_ingest_outbox
             WHEN EXISTS (SELECT 1 FROM temp.memory_outbox_capture WHERE paused = 1)
             BEGIN SELECT RAISE(IGNORE); END;
             DELETE FROM temp.memory_outbox_capture;",
        )?;
        if !enabled {
            guard.execute(
                "INSERT INTO temp.memory_outbox_capture(paused) VALUES (1)",
                [],
            )?;
        }
        Ok(())
    }

    /// Fetches a batch of pending outbox records ordered by enqueued timestamp.
    pub fn fetch_memory_outbox(
        &self,
        limit: usize,
    ) -> Result<Vec<MemoryOutboxRecord>, LedgerError> {
        let guard = self.lock_connection().map_err(LedgerError::Database)?;
        let mut statement = guard.prepare(
            "SELECT id, harness_id, native_session_id, project_id, event_kind, payload_json, enqueued_at, status \
             FROM memory_ingest_outbox \
             WHERE status = 'pending' \
             ORDER BY enqueued_at ASC, rowid ASC \
             LIMIT ?1",
        )?;
        let rows = statement
            .query_map(params![limit as i64], |row| {
                Ok(MemoryOutboxRecord {
                    id: row.get(0)?,
                    harness_id: row.get(1)?,
                    native_session_id: row.get(2)?,
                    project_id: row.get(3)?,
                    event_kind: row.get(4)?,
                    payload_json: row.get(5)?,
                    enqueued_at: row.get(6)?,
                    status: row.get(7)?,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    /// Acknowledges processed outbox records by deleting them atomically.
    pub fn acknowledge_memory_outbox(&self, ids: &[String]) -> Result<usize, LedgerError> {
        if ids.is_empty() {
            return Ok(0);
        }
        let mut guard = self.lock_connection().map_err(LedgerError::Database)?;
        let transaction = guard.transaction()?;
        let mut deleted = 0;
        for id in ids {
            deleted += transaction.execute(
                "DELETE FROM memory_ingest_outbox WHERE id = ?1",
                params![id],
            )?;
        }
        transaction.commit()?;
        Ok(deleted)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample(id: &str) -> MemoryOutboxRecord {
        MemoryOutboxRecord {
            id: id.to_string(),
            harness_id: "claude_code".to_string(),
            native_session_id: "session-123".to_string(),
            project_id: None,
            event_kind: "message".to_string(),
            payload_json: "{}".to_string(),
            enqueued_at: 1000,
            status: "pending".to_string(),
        }
    }

    #[test]
    fn paused_capture_skips_inserts_without_error_and_resume_restores_them() {
        let store = Store::open_in_memory().unwrap();
        store.enqueue_memory_outbox(&sample("before")).unwrap();

        store.set_memory_outbox_capture(false).unwrap();
        for index in 0..100 {
            store
                .enqueue_memory_outbox(&sample(&format!("while-paused-{index}")))
                .unwrap();
        }
        let pending = store.fetch_memory_outbox(500).unwrap();
        assert_eq!(pending.len(), 1, "no rows accumulate while paused");
        assert_eq!(pending[0].id, "before", "already queued rows are kept");

        // Pausing twice and resuming are idempotent.
        store.set_memory_outbox_capture(false).unwrap();
        store.set_memory_outbox_capture(true).unwrap();
        store.enqueue_memory_outbox(&sample("after")).unwrap();
        let ids: Vec<_> = store
            .fetch_memory_outbox(500)
            .unwrap()
            .into_iter()
            .map(|record| record.id)
            .collect();
        assert_eq!(ids, ["before", "after"]);
    }

    #[test]
    fn a_store_that_never_pauses_captures_by_default() {
        let store = Store::open_in_memory().unwrap();
        store.enqueue_memory_outbox(&sample("one")).unwrap();
        assert_eq!(store.fetch_memory_outbox(10).unwrap().len(), 1);
    }

    #[test]
    fn outbox_enqueue_fetch_and_acknowledge() {
        let store = Store::open_in_memory().unwrap();
        let record = MemoryOutboxRecord {
            id: "outbox:1".to_string(),
            harness_id: "claude_code".to_string(),
            native_session_id: "session-123".to_string(),
            project_id: Some("proj-456".to_string()),
            event_kind: "message".to_string(),
            payload_json: "{}".to_string(),
            enqueued_at: 1000,
            status: "pending".to_string(),
        };

        store.enqueue_memory_outbox(&record).unwrap();

        let pending = store.fetch_memory_outbox(10).unwrap();
        assert_eq!(pending.len(), 1);
        assert_eq!(pending[0], record);

        let acked = store
            .acknowledge_memory_outbox(&["outbox:1".to_string()])
            .unwrap();
        assert_eq!(acked, 1);

        let after = store.fetch_memory_outbox(10).unwrap();
        assert!(after.is_empty());
    }
}
