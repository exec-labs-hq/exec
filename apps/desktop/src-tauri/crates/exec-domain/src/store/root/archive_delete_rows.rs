use super::super::db_error;
use rusqlite::{params, Transaction};

pub(super) fn purge(
    tx: &Transaction<'_>,
    user: &str,
    thread: &str,
    task: Option<&str>,
) -> Result<(), String> {
    let conversations =
        "SELECT id FROM conversations WHERE user_id=?1 AND thread_id=?2 AND (?3 IS NULL OR id=?3)";
    let items =
        format!("SELECT id FROM conversation_items WHERE conversation_id IN ({conversations})");
    let turns =
        format!("SELECT id FROM conversation_turns WHERE conversation_id IN ({conversations})");
    let runs = "SELECT id FROM runs WHERE user_id=?1 AND thread_id=?2 AND ?3 IS NULL";
    let workers = format!("SELECT id FROM orchestration_workers WHERE run_id IN ({runs})");
    // Ordering keeps constraints enabled and preserves unrelated rows. Historic
    // cross-scope pointers are cleared instead of deleting their owning scope.
    let statements = [
        format!("UPDATE threads SET last_active_conversation_id=NULL WHERE last_active_conversation_id IN ({conversations})"),
        format!("DELETE FROM cloud_collection_outbox WHERE user_id=?1 AND ((entity_kind='thread' AND entity_id=?2 AND ?3 IS NULL) OR (entity_kind='conversation' AND entity_id IN ({conversations})) OR (entity_kind='conversation_item' AND entity_id IN ({items})))"),
        format!("DELETE FROM memory_ingest_outbox WHERE id IN (SELECT 'outbox:'||owned.native_event_id FROM conversation_items AS owned WHERE owned.conversation_id IN ({conversations}) AND NOT EXISTS (SELECT 1 FROM conversation_items AS remaining WHERE remaining.native_event_id=owned.native_event_id AND remaining.conversation_id NOT IN ({conversations})) UNION SELECT 'outbox:completion:'||owned.native_event_id FROM conversation_items AS owned WHERE owned.conversation_id IN ({conversations}) AND NOT EXISTS (SELECT 1 FROM conversation_items AS remaining WHERE remaining.native_event_id=owned.native_event_id AND remaining.conversation_id NOT IN ({conversations})))"),
        format!("DELETE FROM notifications WHERE user_id=?1 AND ((subject_kind IN ('thread','worktree') AND subject_id=?2 AND ?3 IS NULL) OR (subject_kind='conversation' AND subject_id IN ({conversations})) OR (subject_kind='run' AND subject_id IN ({runs})) OR (subject_kind='worker' AND subject_id IN ({workers})))"),
        format!("DELETE FROM usage_events WHERE user_id=?1 AND ((thread_id=?2 AND ?3 IS NULL) OR realtime_session_id IN (SELECT id FROM realtime_sessions WHERE conversation_id IN ({conversations})))"),
        format!("UPDATE realtime_sessions SET predecessor_id=NULL WHERE predecessor_id IN (SELECT id FROM realtime_sessions WHERE conversation_id IN ({conversations}))"),
        format!("DELETE FROM realtime_sessions WHERE conversation_id IN ({conversations})"),
        "DELETE FROM orchestration_queued_requests WHERE thread_id=?2 AND user_id=?1 AND ?3 IS NULL".into(),
        format!("UPDATE orchestration_queued_requests SET parent_worker_id=NULL WHERE parent_worker_id IN ({workers})"),
        format!("UPDATE orchestration_workers SET parent_worker_id=NULL WHERE parent_worker_id IN ({workers})"),
        format!("DELETE FROM runs WHERE id IN ({runs})"),
        format!("DELETE FROM harness_subagent_tasks WHERE conversation_id IN ({conversations}) OR spawn_turn_id IN ({turns})"),
        format!("DELETE FROM artifact_ingests WHERE conversation_id IN ({conversations})"),
        format!("DELETE FROM conversation_item_content_blocks WHERE conversation_item_id IN ({items})"),
        format!("DELETE FROM conversation_item_identities WHERE conversation_id IN ({conversations})"),
        format!("DELETE FROM conversation_item_artifacts WHERE conversation_item_id IN ({items})"),
        format!("DELETE FROM turn_execution_evidence WHERE thread_id=?2 AND turn_id IN ({turns})"),
        format!("UPDATE conversation_items SET turn_id=NULL WHERE turn_id IN ({turns})"),
        format!("UPDATE conversation_items SET parent_item_id=NULL WHERE parent_item_id IN ({items})"),
        format!("DELETE FROM conversation_turns WHERE conversation_id IN ({conversations})"),
        format!("DELETE FROM conversation_search_fts WHERE rowid IN (SELECT rowid FROM conversation_items WHERE conversation_id IN ({conversations}))"),
        format!("DELETE FROM conversation_items WHERE conversation_id IN ({conversations})"),
        format!("DELETE FROM artifact_objects WHERE conversation_id IN ({conversations})"),
        format!("DELETE FROM conversations WHERE id IN ({conversations})"),
        // A fence is keyed by worktree, so no foreign key removes it with the thread.
        "DELETE FROM worktree_write_lease_fences WHERE worktree_key=?2 AND ?3 IS NULL".into(),
        "DELETE FROM threads WHERE id=?2 AND user_id=?1 AND state='archived' AND ?3 IS NULL".into(),
    ];
    for sql in statements {
        tx.execute(&sql, params![user, thread, task])
            .map_err(db_error)?;
    }
    Ok(())
}
