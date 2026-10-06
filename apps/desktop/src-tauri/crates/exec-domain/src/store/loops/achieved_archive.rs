//! Durable cleanup after an achieved Run has closed its parent session.

use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};

use super::super::{db_error, Store};
use super::events::append_event;

#[path = "achieved_archive_state.rs"]
mod state;
use state::{decode, ELIGIBLE, MAX_ATTEMPTS};
#[path = "achieved_archive_lifecycle.rs"]
mod lifecycle;
pub(in crate::store) use lifecycle::complete_workspace_archive;
pub use state::{ArchiveLedger, ArchiveStage};

#[derive(Debug, Clone)]
pub struct AchievedArchive {
    pub run_id: String,
    pub user_id: String,
    pub thread_id: String,
    pub thread_state: String,
    pub seq: i64,
    pub ledger: ArchiveLedger,
}

impl Store {
    /// Read a fair bounded page, including archived threads whose receipt was
    /// not yet recorded before a crash. Frozen opt-out always wins a later edit.
    pub fn achieved_archive_candidates(
        &self,
        user_id: &str,
        now_ms: i64,
        limit: i64,
    ) -> Result<Vec<AchievedArchive>, String> {
        let db = self.lock_connection()?;
        let sql = format!("{ELIGIBLE} AND run.user_id=?3
          AND (event.text IS NULL OR (CASE WHEN json_valid(event.text) THEN
            json_extract(event.text,'$.stage') IN ('ready','reserved','running','waiting','failed','exhausted') AND
            json_type(event.text,'$.attempt')='integer' AND json_extract(event.text,'$.attempt') BETWEEN 0 AND 3 AND
            json_type(event.text,'$.not_before_ms')='integer' AND
            json_type(event.text,'$.attempt_at_ms')='integer' AND
            json_type(event.text,'$.operation_id') IN ('text','null') AND
            (SELECT COUNT(*) FROM json_each(event.text))=5 AND
            (thread.state='archived' OR (json_extract(event.text,'$.stage')<>'exhausted'
              AND json_extract(event.text,'$.not_before_ms')<=?1)) ELSE 0 END))
          ORDER BY COALESCE(event.at_ms,run.ended_at_ms,run.created_at_ms),run.id LIMIT ?2");
        let mut statement = db.prepare(&sql).map_err(db_error)?;
        let rows = statement
            .query_map(params![now_ms, limit.clamp(1, 20), user_id], read_row)
            .map_err(db_error)?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(db_error)
    }

    /// Repeat admission under the write lock and persist the attempt before
    /// invoking the archive operation. A second lane sees the same attempt.
    pub fn claim_achieved_archive(
        &self,
        candidate: &AchievedArchive,
        now_ms: i64,
    ) -> Result<Option<AchievedArchive>, String> {
        let mut db = self.lock_connection()?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let Some(mut current) = load(&tx, &candidate.user_id, &candidate.run_id)? else {
            return Ok(None);
        };
        if current.seq != candidate.seq || current.ledger.stage == ArchiveStage::Done {
            return Ok(None);
        }
        if current.thread_state == "archived" {
            return Ok(Some(current));
        }
        if current.ledger.not_before_ms > now_ms {
            return Ok(None);
        }
        if current.ledger.stage == ArchiveStage::Exhausted {
            return Ok(None);
        }
        if matches!(
            current.ledger.stage,
            ArchiveStage::Ready | ArchiveStage::Failed
        ) {
            if current.thread_state != "active" || current.ledger.attempt >= MAX_ATTEMPTS {
                return Ok(None);
            }
            current.ledger.attempt += 1;
            current.ledger.stage = ArchiveStage::Reserved;
            current.ledger.operation_id = None;
            current.ledger.attempt_at_ms = now_ms;
            current.ledger.not_before_ms = now_ms.saturating_add(10_000);
            write(&tx, &mut current, now_ms)?;
        }
        tx.commit().map_err(db_error)?;
        Ok(Some(current))
    }

    /// Undo a reservation only when no archive operation was admitted and the
    /// exact claimed event is still current. A newer receipt always wins.
    pub fn release_unstarted_achieved_archive(
        &self,
        before: &AchievedArchive,
        claimed: &AchievedArchive,
        now_ms: i64,
    ) -> Result<bool, String> {
        let mut db = self.lock_connection()?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let Some(mut current) = load(&tx, &claimed.user_id, &claimed.run_id)? else {
            return Ok(false);
        };
        if current.seq != claimed.seq
            || current.ledger.stage != ArchiveStage::Reserved
            || current.ledger.operation_id.is_some()
            || current.ledger.attempt != before.ledger.attempt + 1
        {
            return Ok(false);
        }
        current.ledger = before.ledger.clone();
        write(&tx, &mut current, now_ms)?;
        tx.commit().map_err(db_error)?;
        Ok(true)
    }

    /// Fence every response against the exact latest cleanup event. Free-form
    /// operation errors and filesystem paths never enter the Run timeline.
    pub fn record_achieved_archive(
        &self,
        task: &AchievedArchive,
        stage: ArchiveStage,
        operation_id: Option<&str>,
        now_ms: i64,
    ) -> Result<bool, String> {
        if operation_id.is_some_and(|id| {
            id.is_empty()
                || id.len() > 128
                || !id
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
        }) {
            return Err("Archive operation identity is not valid.".into());
        }
        let mut db = self.lock_connection()?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let Some(mut current) = load(&tx, &task.user_id, &task.run_id)? else {
            return Ok(false);
        };
        if current.seq != task.seq {
            return Ok(false);
        }
        current.ledger.stage = stage;
        if let Some(id) = operation_id {
            current.ledger.operation_id = Some(id.into());
        }
        current.ledger.not_before_ms = match stage {
            ArchiveStage::Failed if current.ledger.attempt >= MAX_ATTEMPTS => {
                current.ledger.stage = ArchiveStage::Exhausted;
                now_ms
            }
            ArchiveStage::Failed => {
                now_ms.saturating_add(5_000 * (1_i64 << current.ledger.attempt.saturating_sub(1)))
            }
            ArchiveStage::Running | ArchiveStage::Waiting => now_ms.saturating_add(10_000),
            _ => now_ms,
        };
        write(&tx, &mut current, now_ms)?;
        tx.commit().map_err(db_error)?;
        Ok(true)
    }

    /// Called after the archive supervisor holds exclusive session admission.
    /// Includes starts not yet bound to a Run, so late user work is preserved.
    pub fn achieved_archive_workspace_idle(
        &self,
        user_id: &str,
        thread_id: &str,
    ) -> Result<bool, String> {
        self.lock_connection()?.query_row(
            "SELECT EXISTS(SELECT 1 FROM threads WHERE id=?1 AND user_id=?2 AND kind='repository' AND deleted_at IS NULL)
             AND NOT EXISTS(SELECT 1 FROM runs WHERE thread_id=?1 AND phase<>'settled')
             AND NOT EXISTS(SELECT 1 FROM agent_start_requests WHERE thread_id=?1 AND closed_at_ms IS NULL AND state<>'failed')",
            params![thread_id,user_id], |row| row.get(0)).map_err(db_error)
    }
}

fn read_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<AchievedArchive> {
    let text: Option<String> = row.get(5)?;
    let ledger = decode(text.as_deref()).ok_or_else(|| rusqlite::Error::InvalidQuery)?;
    Ok(AchievedArchive {
        run_id: row.get(0)?,
        user_id: row.get(1)?,
        thread_id: row.get(2)?,
        thread_state: row.get(3)?,
        seq: row.get::<_, Option<i64>>(4)?.unwrap_or(0),
        ledger,
    })
}

fn load(db: &Connection, user_id: &str, run_id: &str) -> Result<Option<AchievedArchive>, String> {
    db.query_row(
        &format!("{ELIGIBLE} AND run.id=?1 AND run.user_id=?2"),
        params![run_id, user_id],
        read_row,
    )
    .optional()
    .map_err(db_error)
}

fn write(db: &Connection, task: &mut AchievedArchive, now_ms: i64) -> Result<(), String> {
    let text = serde_json::to_string(&task.ledger)
        .map_err(|_| "Archive state could not be recorded.".to_string())?;
    if text.len() > 400 {
        return Err("Archive state is too large.".into());
    }
    append_event(
        db,
        &task.run_id,
        "archive",
        Some(task.ledger.stage.code()),
        &text,
        now_ms,
    )?;
    task.seq = db
        .query_row(
            "SELECT MAX(seq) FROM loop_run_events WHERE run_id=?1",
            [&task.run_id],
            |row| row.get(0),
        )
        .map_err(db_error)?;
    Ok(())
}

#[cfg(test)]
#[path = "achieved_archive_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "achieved_archive_owner_tests.rs"]
mod owner_tests;

#[cfg(test)]
#[path = "achieved_archive_lifecycle_tests.rs"]
mod lifecycle_tests;
