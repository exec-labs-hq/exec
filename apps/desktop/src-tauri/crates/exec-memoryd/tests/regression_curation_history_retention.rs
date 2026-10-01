//! Curation completion and source controls must not erase one another's queue history.

use exec_memoryd::db::run_migrations;
use exec_memoryd::queue::lifecycle::{
    cancel_jobs, complete_job, fail_or_retry_job, prune_curation_terminal_jobs,
};
use rusqlite::{params, Connection, OptionalExtension};

fn database() -> Connection {
    let mut conn = Connection::open_in_memory().unwrap();
    run_migrations(&mut conn).unwrap();
    conn
}

fn insert_job(conn: &Connection, id: &str, kind: &str, status: &str, updated_at: i64) {
    conn.execute(
        "INSERT INTO sync_queue (id, work_kind, reason, status, created_at, updated_at)
         VALUES (?1, ?2, 'test', ?3, ?4, ?4)",
        params![id, kind, status, updated_at],
    )
    .unwrap();
}

fn status(conn: &Connection, id: &str) -> Option<String> {
    conn.query_row("SELECT status FROM sync_queue WHERE id = ?1", [id], |row| {
        row.get(0)
    })
    .optional()
    .unwrap()
}

#[test]
fn completed_chat_preserves_other_recent_chats_and_source_history() {
    let conn = database();
    insert_job(&conn, "earlier-chat", "curate_trajectory", "complete", 1);
    insert_job(&conn, "source-result", "reindex", "complete", 2);
    insert_job(&conn, "current-chat", "curate_trajectory", "running", 3);

    complete_job(&conn, "current-chat").unwrap();

    assert_eq!(status(&conn, "current-chat").as_deref(), Some("complete"));
    assert_eq!(status(&conn, "earlier-chat").as_deref(), Some("complete"));
    assert_eq!(status(&conn, "source-result").as_deref(), Some("complete"));
}

#[test]
fn cancel_all_source_sync_leaves_curation_work_untouched() {
    let mut conn = database();
    insert_job(&conn, "queued-chat", "curate_trajectory", "queued", 1);
    insert_job(&conn, "blocked-chat", "curate_trajectory", "blocked", 2);
    insert_job(&conn, "source-sync", "reconcile_source", "queued", 3);
    insert_job(&conn, "reindex", "reindex", "running", 4);

    cancel_jobs(&mut conn, None).unwrap();

    assert_eq!(status(&conn, "queued-chat").as_deref(), Some("queued"));
    assert_eq!(status(&conn, "blocked-chat").as_deref(), Some("blocked"));
    let active_sync_jobs: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM sync_queue
             WHERE work_kind IN ('reconcile_source', 'reindex')
               AND status IN ('queued', 'leased', 'running', 'retry_wait')",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(active_sync_jobs, 0);
}

#[test]
fn failed_reindex_does_not_prune_completed_chat_history() {
    let mut conn = database();
    insert_job(&conn, "finished-chat", "curate_trajectory", "complete", 1);
    insert_job(&conn, "failed-index", "reindex", "running", 2);
    conn.execute(
        "UPDATE sync_queue SET max_attempts = 1 WHERE id = 'failed-index'",
        [],
    )
    .unwrap();

    fail_or_retry_job(&mut conn, "failed-index", "test_failure").unwrap();

    assert_eq!(status(&conn, "finished-chat").as_deref(), Some("complete"));
    assert_eq!(status(&conn, "failed-index").as_deref(), Some("failed"));
}

#[test]
fn curation_prune_includes_legacy_completed_rows() {
    let conn = database();
    insert_job(&conn, "legacy-chat", "curate_trajectory", "completed", 1);
    insert_job(&conn, "current-chat", "curate_trajectory", "complete", 2);

    let removed = prune_curation_terminal_jobs(&conn, 1).unwrap();

    assert_eq!(removed, 1);
    assert_eq!(status(&conn, "legacy-chat"), None);
    assert_eq!(status(&conn, "current-chat").as_deref(), Some("complete"));
}
