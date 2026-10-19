//! Recovery scans use the state index without changing established migration receipts.
use exec_memoryd::db::run_runtime_migrations;
use rusqlite::{params, Connection};
use sha2::{Digest, Sha256};

#[test]
fn version_two_upgrades_idempotently_and_preserves_existing_checksums() {
    let mut conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(
        "CREATE TABLE memory_schema_migrations(
         version INTEGER PRIMARY KEY,checksum TEXT NOT NULL,applied_at INTEGER NOT NULL)",
    )
    .unwrap();
    let prior = [
        (1, include_str!("../migrations/0001_exec_db_baseline.sql")),
        (2, include_str!("../migrations/0002_note_search.sql")),
    ];
    for (version, sql) in prior {
        conn.execute_batch(sql).unwrap();
        conn.execute(
            "INSERT INTO memory_schema_migrations VALUES(?1,?2,100)",
            params![version, format!("{:x}", Sha256::digest(sql.as_bytes()))],
        )
        .unwrap();
    }
    conn.execute_batch(
        "INSERT INTO memory_write_operations
         VALUES('completed','edit','{}',1,'completed',NULL,100,100)",
    )
    .unwrap();
    run_runtime_migrations(&mut conn).unwrap();
    run_runtime_migrations(&mut conn).unwrap();
    let index: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='index'
             AND name='memory_write_operations_state_idx')",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert!(
        index,
        "Recovery must avoid scanning completed operation history"
    );
    for (version, sql) in prior {
        let receipt: (String, i64) = conn
            .query_row(
                "SELECT checksum,applied_at FROM memory_schema_migrations WHERE version=?1",
                [version],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(
            receipt,
            (format!("{:x}", Sha256::digest(sql.as_bytes())), 100)
        );
    }
    let version: i64 = conn
        .query_row(
            "SELECT MAX(version) FROM memory_schema_migrations",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(version, 5);
    for filter in ["state='conflict'", "state IN ('prepared','conflict')"] {
        let plan: String = conn
            .query_row(
                &format!("EXPLAIN QUERY PLAN SELECT intent_json FROM memory_write_operations WHERE {filter}"),
                [],
                |row| row.get(3),
            )
            .unwrap();
        assert!(plan.contains("memory_write_operations_state_idx"), "{plan}");
    }
    let retained: String = conn
        .query_row(
            "SELECT state FROM memory_write_operations WHERE operation_id='completed'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(retained, "completed");
}
