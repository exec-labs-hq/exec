//! Initial failure and accepted stop compete at one durable transaction boundary.
use rusqlite::{params, TransactionBehavior};

use super::settle_worker_attempt_in_transaction;
use crate::store::ledger::{
    append_item_in_transaction, AppendItem, ContentOrigin, ItemKind, ItemSource,
};
use crate::store::orchestration::stop_operations::{
    initial_cleanup_target, retain_initial_cleanup,
};
use crate::store::{db_error, Store};

#[path = "personal_stop_ownership.rs"]
mod personal;

pub struct InitialPromptFailure<'a> {
    pub worker_id: &'a str,
    pub generation: i64,
    pub run_id: &'a str,
    pub item: AppendItem<'a>,
    pub failure_code: &'a str,
    pub now_ms: i64,
}

impl Store {
    /// No failure history, grant, child state, receipt or lease may race a personal stop.
    pub fn fail_initial_worker_prompt(
        &self,
        failure: InitialPromptFailure<'_>,
    ) -> Result<bool, String> {
        let InitialPromptFailure {
            worker_id,
            generation,
            run_id,
            item,
            failure_code,
            now_ms,
        } = failure;
        if item.kind != ItemKind::Error
            || item.source != ItemSource::Host
            || item.content_origin != ContentOrigin::SystemGenerated
        {
            return Err("Invalid initial worker failure record.".into());
        }
        let mut db = self.lock_connection()?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let current:bool=tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM orchestration_workers worker
             JOIN orchestration_worker_attempts attempt ON attempt.worker_id=worker.id AND attempt.generation=worker.current_generation
             JOIN runs run ON run.id=worker.run_id AND run.user_id=?5
             JOIN conversations child ON child.id=attempt.child_conversation_id AND child.user_id=run.user_id AND child.thread_id=run.thread_id
             WHERE worker.id=?1 AND worker.current_generation=?2 AND child.id=?3 AND run.id=?4
               AND worker.parent_worker_id IS NOT NULL AND attempt.state IN ('admitting','running'))",
            params![worker_id,generation,item.conversation_id,run_id,item.user_id],|r|r.get(0),
        ).map_err(db_error)?;
        if !current
            || personal::owns(
                &tx,
                worker_id,
                generation,
                item.conversation_id,
                run_id,
                item.user_id,
                failure_code,
            )?
        {
            return Ok(false);
        }
        let cleanup = if failure_code == "startup_cleanup_pending" {
            initial_cleanup_target(
                &tx,
                worker_id,
                generation,
                item.conversation_id,
                run_id,
                item.user_id,
            )?
        } else {
            None
        };
        append_item_in_transaction(&tx, &item).map_err(|e| e.to_string())?;
        tx.execute(
            "UPDATE conversations SET state='failed',updated_at=?3,
            failed_at_ms=CASE WHEN state<>'failed' THEN ?3*1000 ELSE failed_at_ms END,
            entity_version=entity_version+1 WHERE id=?1 AND user_id=?2 AND deleted_at IS NULL",
            params![item.conversation_id, item.user_id, item.now],
        )
        .map_err(db_error)?;
        tx.execute(
            "UPDATE mcp_conversation_capabilities SET revoked_at_ms=COALESCE(revoked_at_ms,?2)
            WHERE conversation_id=?1",
            params![item.conversation_id, now_ms],
        )
        .map_err(db_error)?;
        let ended = if let Some(target) = cleanup {
            retain_initial_cleanup(&tx, run_id, target, now_ms)?
        } else {
            settle_worker_attempt_in_transaction(
                &tx,
                worker_id,
                generation,
                "failed",
                Some(failure_code),
                now_ms,
            )?
        };
        if !ended {
            return Err("The worker changed before its failure was recorded.".into());
        }
        tx.commit().map_err(db_error)?;
        Ok(true)
    }

    /// A worker's binder owns its complete initial failure. Other create callers keep their state path.
    pub fn mark_non_worker_create_failed(
        &self,
        user: &str,
        conversation: &str,
        now: i64,
    ) -> Result<(), String> {
        let mut db = self.lock_connection()?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let worker:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM orchestration_worker_attempts attempt
            JOIN orchestration_workers worker ON worker.id=attempt.worker_id
            JOIN runs run ON run.id=worker.run_id AND run.user_id=?1
            JOIN conversations child ON child.id=attempt.child_conversation_id AND child.user_id=run.user_id AND child.thread_id=run.thread_id
            WHERE child.id=?2 AND worker.parent_worker_id IS NOT NULL)",params![user,conversation],|r|r.get(0)).map_err(db_error)?;
        if !worker {
            tx.execute(
                "UPDATE conversations SET state='failed',updated_at=?3,
                failed_at_ms=CASE WHEN state<>'failed' THEN ?3*1000 ELSE failed_at_ms END,
                entity_version=entity_version+1 WHERE id=?1 AND user_id=?2 AND deleted_at IS NULL",
                params![conversation, user, now],
            )
            .map_err(db_error)?;
        }
        tx.commit().map_err(db_error)
    }
}

#[cfg(test)]
#[path = "personal_initial_cleanup_tests.rs"]
mod cleanup_tests;
