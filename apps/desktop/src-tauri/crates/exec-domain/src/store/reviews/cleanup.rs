use rusqlite::params;

use super::super::{db_error, Store};
use super::types::WorkspaceCleanupRecord;

impl Store {
    /// Persist a workspace cleanup obligation before capture creates any owned
    /// resource. A conflicting batch id is refused rather than overwritten,
    /// because the existing row may be the only route back to a live Git pin.
    pub fn record_workspace_review_cleanup(
        &self,
        batch_id: &str,
        user_id: &str,
        thread_id: &str,
        process_epoch: &str,
    ) -> Result<(), String> {
        self.lock_connection()?
            .execute(
                "INSERT INTO workspace_review_cleanup_operations( \
                   batch_id,user_id,thread_id,process_epoch,created_at \
                 ) VALUES(?1,?2,?3,?4,?5)",
                params![
                    batch_id,
                    user_id,
                    thread_id,
                    process_epoch,
                    chrono::Utc::now().timestamp(),
                ],
            )
            .map_err(db_error)?;
        Ok(())
    }

    /// Add the exact captured tree once it is known. A partial capture leaves
    /// this empty, in which case cleanup resolves the batch's opaque ref first.
    pub fn set_workspace_review_cleanup_tree(
        &self,
        batch_id: &str,
        tree_oid: &str,
    ) -> Result<(), String> {
        let changed = self
            .lock_connection()?
            .execute(
                "UPDATE workspace_review_cleanup_operations SET tree_oid=?2 WHERE batch_id=?1",
                params![batch_id, tree_oid],
            )
            .map_err(db_error)?;
        if changed != 1 {
            return Err("missing workspace review cleanup obligation".to_string());
        }
        Ok(())
    }

    /// Forget only a cleanup obligation whose Git pin and export are proven
    /// absent. This is idempotent so completion can race recovery safely.
    pub fn forget_workspace_review_cleanup(&self, batch_id: &str) -> Result<(), String> {
        self.lock_connection()?
            .execute(
                "DELETE FROM workspace_review_cleanup_operations WHERE batch_id=?1",
                params![batch_id],
            )
            .map_err(db_error)?;
        Ok(())
    }

    /// Retire every workspace run journal once the derived batch is terminal
    /// and its one shared export has been verified gone. Keeping only the last
    /// finisher's row would make completed batches accumulate recovery work.
    pub fn forget_workspace_review_run_journals(
        &self,
        user_id: &str,
        batch_id: &str,
    ) -> Result<(), String> {
        self.lock_connection()?
            .execute(
                "DELETE FROM review_run_operations \
                 WHERE user_id=?1 AND batch_id=?2 AND scope='workspace'",
                params![user_id, batch_id],
            )
            .map_err(db_error)?;
        Ok(())
    }

    /// Cleanup obligations from a dead native process. Current-epoch captures
    /// may still be writing, so they are deliberately invisible to this query.
    pub fn stale_workspace_review_cleanups(
        &self,
        user_id: &str,
        current_epoch: &str,
    ) -> Result<Vec<WorkspaceCleanupRecord>, String> {
        let connection = self.lock_connection()?;
        let mut statement = connection
            .prepare(
                "SELECT batch_id,user_id,thread_id,tree_oid \
                 FROM workspace_review_cleanup_operations \
                 WHERE user_id=?1 AND process_epoch<>?2 \
                 ORDER BY created_at,batch_id",
            )
            .map_err(db_error)?;
        let rows = statement
            .query_map(params![user_id, current_epoch], |row| {
                Ok(WorkspaceCleanupRecord {
                    batch_id: row.get(0)?,
                    user_id: row.get(1)?,
                    thread_id: row.get(2)?,
                    tree_oid: row.get(3)?,
                })
            })
            .map_err(db_error)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(db_error)
    }
}
