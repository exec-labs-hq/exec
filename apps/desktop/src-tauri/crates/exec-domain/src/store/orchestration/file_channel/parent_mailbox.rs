use rusqlite::{params, OptionalExtension, TransactionBehavior};

use super::super::super::{db_error, Store};
use super::super::MailboxEntry;

/// Durable coalescing state for one direct parent's child-mailbox wake.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParentMailboxWake {
    pub run_id: String,
    pub parent_worker_id: String,
    pub last_wake_at_ms: i64,
    pub pending_mail_at_last_wake: i64,
    pub updated_at_ms: i64,
}

/// One live orchestrator with unacknowledged mail from its direct children.
///
/// The daemon uses this bounded projection to decide which managed
/// conversation to wake. It contains only durable facts: the current attempt
/// identity, direct-child backlog, and the prior coalescing record.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DirectParentWakeCandidate {
    pub run_id: String,
    pub parent_worker_id: String,
    pub generation: i64,
    pub user_id: String,
    pub thread_id: String,
    pub conversation_id: Option<String>,
    pub conversation_state: Option<String>,
    pub pending_mail: i64,
    pub oldest_mail_at_ms: i64,
    pub last_wake_at_ms: Option<i64>,
    pub pending_mail_at_last_wake: Option<i64>,
}

fn read_mailbox_entry(row: &rusqlite::Row<'_>) -> rusqlite::Result<MailboxEntry> {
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

impl Store {
    /// Return a bounded oldest-first page of live parents with direct-child mail.
    ///
    /// A parent is eligible only while its current attempt is admitting or
    /// running. Mail remains eligible until the parent acknowledges it, even
    /// if the child itself has subsequently stopped.
    pub fn direct_parent_wake_candidates(
        &self,
        limit: i64,
    ) -> Result<Vec<DirectParentWakeCandidate>, String> {
        let guard = self.lock_connection()?;
        let mut statement = guard
            .prepare(
                "SELECT run.id,parent.id,parent.current_generation,
                        run.user_id,run.thread_id,conversation.id,conversation.state,
                        COUNT(box.entry_id),MIN(box.created_at_ms),
                        wake.last_wake_at_ms,wake.pending_mail_at_last_wake
                 FROM orchestration_workers AS parent
                 JOIN runs AS run ON run.id=parent.run_id
                 JOIN orchestration_worker_attempts AS parent_attempt
                   ON parent_attempt.worker_id=parent.id
                  AND parent_attempt.generation=parent.current_generation
                 LEFT JOIN conversations AS conversation
                   ON conversation.id=parent_attempt.child_conversation_id
                  AND conversation.deleted_at IS NULL
                 JOIN orchestration_workers AS child
                   ON child.run_id=parent.run_id AND child.parent_worker_id=parent.id
                 JOIN orchestration_mailbox AS box
                   ON box.worker_id=child.id
                  AND box.generation=child.current_generation
                  AND box.acknowledged_at_ms IS NULL
                 LEFT JOIN orchestration_parent_worker_wakes AS wake
                   ON wake.run_id=parent.run_id AND wake.parent_worker_id=parent.id
                 WHERE run.phase<>'settled'
                   AND parent.role='orchestrator'
                   AND parent_attempt.state IN ('admitting','running')
                 GROUP BY run.id,parent.id,parent.current_generation,
                          run.user_id,run.thread_id,conversation.id,conversation.state,
                          wake.last_wake_at_ms,wake.pending_mail_at_last_wake
                 ORDER BY MIN(box.created_at_ms),parent.id
                 LIMIT ?1",
            )
            .map_err(db_error)?;
        let candidates = statement
            .query_map([limit.clamp(1, 1_000)], |row| {
                Ok(DirectParentWakeCandidate {
                    run_id: row.get(0)?,
                    parent_worker_id: row.get(1)?,
                    generation: row.get(2)?,
                    user_id: row.get(3)?,
                    thread_id: row.get(4)?,
                    conversation_id: row.get(5)?,
                    conversation_state: row.get(6)?,
                    pending_mail: row.get(7)?,
                    oldest_mail_at_ms: row.get(8)?,
                    last_wake_at_ms: row.get(9)?,
                    pending_mail_at_last_wake: row.get(10)?,
                })
            })
            .map_err(db_error)?
            .map(|row| row.map_err(db_error))
            .collect::<Result<Vec<_>, _>>()?;
        Ok(candidates)
    }

    /// Count current, unacknowledged mail from exactly one parent's children.
    pub fn direct_parent_unacknowledged_mail_count(
        &self,
        run_id: &str,
        parent_worker_id: &str,
    ) -> Result<i64, String> {
        self.lock_connection()?
            .query_row(
                "SELECT COUNT(*)
                 FROM orchestration_mailbox AS box
                 JOIN orchestration_workers AS child ON child.id=box.worker_id
                 JOIN orchestration_workers AS parent
                   ON parent.id=child.parent_worker_id AND parent.run_id=child.run_id
                 WHERE child.run_id=?1 AND child.parent_worker_id=?2
                   AND parent.role='orchestrator'
                   AND box.generation=child.current_generation
                   AND box.acknowledged_at_ms IS NULL",
                params![run_id, parent_worker_id],
                |row| row.get(0),
            )
            .map_err(db_error)
    }

    /// Read one bounded page of current child mail for one direct parent.
    ///
    /// Delivery remains at-least-once until the parent acknowledges each entry.
    /// A child of a different tree node cannot appear in this result.
    pub fn mailbox_drain_for_direct_parent(
        &self,
        run_id: &str,
        parent_worker_id: &str,
        limit: i64,
        now_ms: i64,
    ) -> Result<Vec<MailboxEntry>, String> {
        let mut guard = self.lock_connection()?;
        let transaction = guard
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let entries = transaction
            .prepare(
                "SELECT box.entry_id,box.worker_id,box.generation,box.sequence,
                        box.kind,box.payload_text,box.created_at_ms,box.delivered_at_ms,
                        box.acknowledged_at_ms
                 FROM orchestration_mailbox AS box
                 JOIN orchestration_workers AS child ON child.id=box.worker_id
                 JOIN orchestration_workers AS parent
                   ON parent.id=child.parent_worker_id AND parent.run_id=child.run_id
                 WHERE child.run_id=?1 AND child.parent_worker_id=?2
                   AND parent.role='orchestrator'
                   AND box.generation=child.current_generation
                   AND box.acknowledged_at_ms IS NULL
                 ORDER BY box.created_at_ms,box.worker_id,box.sequence
                 LIMIT ?3",
            )
            .map_err(db_error)?
            .query_map(
                params![run_id, parent_worker_id, limit.clamp(1, 1_000)],
                read_mailbox_entry,
            )
            .map_err(db_error)?
            .map(|row| row.map_err(db_error))
            .collect::<Result<Vec<_>, _>>()?;
        for entry in &entries {
            transaction
                .execute(
                    "UPDATE orchestration_mailbox
                     SET delivered_at_ms=COALESCE(delivered_at_ms,?4)
                     WHERE worker_id=?1 AND generation=?2 AND sequence=?3",
                    params![entry.worker_id, entry.generation, entry.sequence, now_ms],
                )
                .map_err(db_error)?;
        }
        transaction.commit().map_err(db_error)?;
        Ok(entries)
    }

    /// Persist coalescing state for a wake addressed to one direct parent.
    ///
    /// The insert-select rejects an arbitrary worker id and only permits an
    /// existing orchestrator in the specified Run.
    pub fn record_direct_parent_wake(
        &self,
        run_id: &str,
        parent_worker_id: &str,
        pending_mail: i64,
        now_ms: i64,
    ) -> Result<bool, String> {
        if pending_mail < 0 {
            return Err("The parent wake is invalid.".to_string());
        }
        let changed = self
            .lock_connection()?
            .execute(
                "INSERT INTO orchestration_parent_worker_wakes(
                   run_id,parent_worker_id,last_wake_at_ms,pending_mail_at_last_wake,updated_at_ms
                 )
                 SELECT worker.run_id,worker.id,?3,?4,?3
                 FROM orchestration_workers AS worker
                 JOIN runs AS run ON run.id=worker.run_id
                 WHERE worker.run_id=?1 AND worker.id=?2
                   AND worker.role='orchestrator' AND run.phase<>'settled'
                 ON CONFLICT(run_id,parent_worker_id) DO UPDATE SET
                   last_wake_at_ms=excluded.last_wake_at_ms,
                   pending_mail_at_last_wake=excluded.pending_mail_at_last_wake,
                   updated_at_ms=excluded.updated_at_ms",
                params![run_id, parent_worker_id, now_ms, pending_mail],
            )
            .map_err(db_error)?;
        Ok(changed == 1)
    }

    /// Read the latest coalescing record for one direct parent.
    pub fn direct_parent_wake(
        &self,
        run_id: &str,
        parent_worker_id: &str,
    ) -> Result<Option<ParentMailboxWake>, String> {
        self.lock_connection()?
            .query_row(
                "SELECT run_id,parent_worker_id,last_wake_at_ms,
                        pending_mail_at_last_wake,updated_at_ms
                 FROM orchestration_parent_worker_wakes
                 WHERE run_id=?1 AND parent_worker_id=?2",
                params![run_id, parent_worker_id],
                |row| {
                    Ok(ParentMailboxWake {
                        run_id: row.get(0)?,
                        parent_worker_id: row.get(1)?,
                        last_wake_at_ms: row.get(2)?,
                        pending_mail_at_last_wake: row.get(3)?,
                        updated_at_ms: row.get(4)?,
                    })
                },
            )
            .optional()
            .map_err(db_error)
    }
}
