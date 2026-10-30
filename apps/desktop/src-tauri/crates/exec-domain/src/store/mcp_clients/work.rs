//! Actual native work keeps ownership after a tool reply, cancellation, or grant revocation.
use crate::store::{db_error, Store};
use rusqlite::{params, TransactionBehavior};

impl Store {
    pub fn retain_external_mcp_work(
        &self,
        session_id: &str,
        native_connection_id: &str,
        user_id: &str,
        epoch: u64,
        now_ms: i64,
    ) -> Result<String, String> {
        if native_connection_id.is_empty() || native_connection_id.len() > 128 {
            return Err("That native session is unavailable.".into());
        }
        let mut guard = self.lock_connection()?;
        let tx = guard
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let session = super::sessions::session(&tx, session_id, now_ms)?
            .filter(|session| session.user_id == user_id && session.account_epoch == epoch)
            .ok_or("This external session has ended.")?;
        let pending: i64 = tx
            .query_row(
                "SELECT COUNT(*) FROM mcp_external_work WHERE finished_at_ms IS NULL",
                [],
                |r| r.get(0),
            )
            .map_err(db_error)?;
        if pending >= 64 {
            return Err("Wait for an active operation to finish before starting another.".into());
        }
        let receipt_id = format!("mcpwork_{}", uuid::Uuid::new_v4().simple());
        tx.execute("INSERT INTO mcp_external_work(receipt_id,external_session_id,run_id,native_connection_id,user_id,account_epoch,created_at_ms)
            VALUES(?1,?2,?3,?4,?5,?6,?7)",params![receipt_id,session_id,session.run_id,native_connection_id,user_id,epoch,now_ms]).map_err(db_error)?;
        tx.commit().map_err(db_error)?;
        Ok(receipt_id)
    }
    /// Completion is cleanup, so it accepts the exact original owner after a revoke.
    pub fn finish_external_mcp_work(
        &self,
        receipt_id: &str,
        native_connection_id: &str,
        user_id: &str,
        now_ms: i64,
    ) -> Result<(), String> {
        let guard = self.lock_connection()?;
        let owned: bool = guard
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM mcp_external_work
            WHERE receipt_id=?1 AND native_connection_id=?2 AND user_id=?3)",
                params![receipt_id, native_connection_id, user_id],
                |r| r.get(0),
            )
            .map_err(db_error)?;
        if !owned {
            return Err("That operation belongs to another session.".into());
        }
        guard
            .execute(
                "UPDATE mcp_external_work SET finished_at_ms=COALESCE(finished_at_ms,?2)
            WHERE receipt_id=?1",
                params![receipt_id, now_ms],
            )
            .map_err(db_error)?;
        Ok(())
    }
    /// A lost native owner cannot prove that a generation or external effect ended.
    pub fn mark_external_mcp_work_owner_lost(
        &self,
        native_connection_id: &str,
        now_ms: i64,
    ) -> Result<usize, String> {
        let mut guard = self.lock_connection()?;
        let tx = guard
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let changed = tx
            .execute(
                "UPDATE mcp_external_work SET uncertain_at_ms=COALESCE(uncertain_at_ms,?2)
            WHERE native_connection_id=?1 AND finished_at_ms IS NULL",
                params![native_connection_id, now_ms],
            )
            .map_err(db_error)?;
        tx.execute("UPDATE runs SET phase='needs_human',children_closed_at_ms=COALESCE(children_closed_at_ms,?2),updated_at_ms=?2,version=version+1
            WHERE phase<>'settled' AND id IN(SELECT run_id FROM mcp_external_work
                WHERE native_connection_id=?1 AND finished_at_ms IS NULL)",params![native_connection_id,now_ms]).map_err(db_error)?;
        tx.commit().map_err(db_error)?;
        Ok(changed)
    }
}

impl Store {
    /// Cleanup on the same authenticated native connection needs no current account authority.
    /// The caller must prove the native channel; the opaque receipt pins its original account.
    pub fn finish_external_mcp_work_for_native(
        &self,
        receipt_id: &str,
        native_connection_id: &str,
        now_ms: i64,
    ) -> Result<(), String> {
        let changed = self
            .lock_connection()?
            .execute(
                "UPDATE mcp_external_work SET finished_at_ms=COALESCE(finished_at_ms,?3)
            WHERE receipt_id=?1 AND native_connection_id=?2",
                params![receipt_id, native_connection_id, now_ms],
            )
            .map_err(db_error)?;
        if changed == 0 {
            return Err("That operation belongs to another session.".into());
        }
        Ok(())
    }
}
