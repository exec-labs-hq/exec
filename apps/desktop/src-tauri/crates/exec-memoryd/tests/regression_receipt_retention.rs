//! Completed operations cost nothing at startup and expire; unresolved ones never do.
use exec_memoryd::db::{self, write_operations::recover_pending};
use rusqlite::{params, Connection};

const DAY: i64 = 86_400;

fn fixture() -> (tempfile::TempDir, Connection) {
    let root = tempfile::tempdir().unwrap();
    let notes = root.path().join("notes");
    let recovery = root.path().join("recovery");
    std::fs::create_dir(&notes).unwrap();
    std::fs::create_dir(&recovery).unwrap();
    let mut conn = Connection::open_in_memory().unwrap();
    db::run_migrations(&mut conn).unwrap();
    db::note_runtime::configure(&conn, &notes, &recovery).unwrap();
    (root, conn)
}

fn intent() -> String {
    serde_json::json!({
        "request_hash": "hash",
        "steps": [],
        "effects": {},
        "result_id": "mem_result",
    })
    .to_string()
}

fn operation(conn: &Connection, id: &str, state: &str, intent_json: &str, age_days: i64) {
    let at = chrono::Utc::now().timestamp() - age_days * DAY;
    conn.execute(
        "INSERT INTO memory_write_operations(operation_id,kind,intent_json,state,created_at,updated_at)
         VALUES(?1,'test',?2,?3,?4,?4)",
        params![id, intent_json, state, at],
    )
    .unwrap();
    if state == "completed" {
        conn.execute(
            "INSERT INTO memory_operation_receipts(operation_id,result_json,completed_at)
             VALUES(?1,'{}',?2)",
            params![id, at],
        )
        .unwrap();
    }
}

fn exists(conn: &Connection, table: &str, id: &str) -> bool {
    conn.query_row(
        &format!("SELECT COUNT(*) FROM {table} WHERE operation_id=?1"),
        [id],
        |row| row.get::<_, i64>(0),
    )
    .unwrap()
        == 1
}

#[test]
fn startup_never_reads_completed_operations() {
    let (_root, mut conn) = fixture();
    operation(&conn, "recent-done", "completed", "not json", 1);
    recover_pending(&mut conn).unwrap();
    assert!(exists(&conn, "memory_operation_receipts", "recent-done"));
}

#[test]
fn expired_receipts_are_removed_and_unresolved_operations_never_are() {
    let (_root, mut conn) = fixture();
    operation(&conn, "old-done", "completed", &intent(), 31);
    operation(&conn, "recent-done", "completed", &intent(), 29);
    operation(&conn, "old-conflict", "conflict", &intent(), 90);
    recover_pending(&mut conn).unwrap();
    for table in ["memory_operation_receipts", "memory_write_operations"] {
        assert!(
            !exists(&conn, table, "old-done"),
            "{table} kept an expired receipt"
        );
    }
    assert!(exists(&conn, "memory_operation_receipts", "recent-done"));
    assert!(exists(&conn, "memory_write_operations", "recent-done"));
    assert!(exists(&conn, "memory_write_operations", "old-conflict"));
}
