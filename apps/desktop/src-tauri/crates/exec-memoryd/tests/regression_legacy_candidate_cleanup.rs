//! Raw failure-log suggestions from the legacy origin are retired; real proposals stay.

use exec_memoryd::db::migrate::MIGRATION_0019_SQL;
use rusqlite::{params, Connection};

#[path = "support/memory_v2.rs"]
mod memory_v2;
use memory_v2::migrated_database;

fn insert(conn: &Connection, id: &str, origin: &str, status: &str, title: &str, body: &str) {
    conn.execute(
        "INSERT INTO memory_candidates (id, scope_kind, scope_id, title, body, status, origin, confidence, content_hash, created_at)
         VALUES (?1, 'user_global', NULL, ?2, ?3, ?4, ?5, 0.85, ?1, 0)",
        params![id, title, body, status, origin],
    )
    .unwrap();
}

fn status(conn: &Connection, id: &str) -> String {
    conn.query_row(
        "SELECT status FROM memory_candidates WHERE id = ?1",
        [id],
        |row| row.get(0),
    )
    .unwrap()
}

#[test]
fn retires_only_pending_legacy_failure_log_suggestions() {
    let conn = migrated_database();
    let log = "When encountering: 36:55: execution error: System Events got an error\n\nSolution applied successfully";
    insert(&conn, "log", "legacy", "pending", "Fix for bash", log);
    insert(
        &conn,
        "approved_log",
        "legacy",
        "approved",
        "Fix for bash",
        log,
    );
    insert(&conn, "scan", "scan", "pending", "Fix for bash", log);
    insert(
        &conn,
        "rule",
        "legacy",
        "pending",
        "Run the package script",
        "Use npm run build before release.",
    );

    conn.execute_batch(MIGRATION_0019_SQL).unwrap();

    assert_eq!(status(&conn, "log"), "dismissed");
    assert_eq!(status(&conn, "approved_log"), "approved");
    assert_eq!(status(&conn, "scan"), "pending");
    assert_eq!(status(&conn, "rule"), "pending");
}
