//! Rebuild derived note indices and trajectory search.

use exec_memory_protocol::errors::MemoryProtocolError;
use rusqlite::TransactionBehavior;

use crate::db::DbHandle;

pub async fn run_full_reindex(db: &DbHandle) -> Result<(), MemoryProtocolError> {
    db.with_write_quiet(|conn| {
        let store=crate::db::note_access::store(conn)?;
        for (_,lane) in crate::db::note_access::lanes(conn,None,None,true)? {store.rebuild_index(&lane).map_err(crate::db::note_access::note_error)?;}
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;

        // Recreate the scoped, disposable corpus from authorized files on the next search.
        tx.execute_batch("DROP TABLE IF EXISTS memory_note_search")
            .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;

        // The standalone index exists until cutover. The external one is rebuilt whenever it is
        // maintained, so the two never disagree about which events they cover.
        if crate::db::trajectory_search::standalone_present(&tx)? {
            tx.execute("DELETE FROM trajectory_fts", [])
                .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;
            tx.execute(
                "INSERT INTO trajectory_fts (trajectory_id, event_id, title, content_text)
                 SELECT trajectory_id, id, COALESCE(tool_name, event_kind), COALESCE(content_redacted, '')
                 FROM trajectory_events WHERE is_active = 1",
                [],
            )
            .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;
        }
        if crate::db::trajectory_search::phase(&tx)? != crate::db::trajectory_search::Phase::Off {
            crate::db::trajectory_search::rebuild(&tx)?;
        }

        tx.commit()
            .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;
        Ok(())
    })
    .await
}
