//! The memory runtime owns a separate ledger and never SQL memory content.

use exec_memoryd::db::run_runtime_migrations as run_migrations;
use rusqlite::Connection;

#[test]
fn baseline_coexists_with_exec_domain_ledger_without_content_tables() {
    let mut conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(
        "CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL);
         INSERT INTO schema_migrations VALUES(65, 123);
         CREATE TABLE unrelated_domain_data(value TEXT);
         INSERT INTO unrelated_domain_data VALUES('preserve');",
    )
    .unwrap();
    run_migrations(&mut conn).unwrap();
    assert_eq!(
        conn.query_row("SELECT version FROM schema_migrations", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        65
    );
    assert_eq!(
        conn.query_row("SELECT COUNT(*) FROM memory_schema_migrations", [], |r| r
            .get::<_, i64>(
            0
        ))
        .unwrap(),
        5
    );
    for name in [
        "memories",
        "memory_events",
        "memory_fts",
        "memory_scope_aliases",
    ] {
        let count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE name=?1",
                [name],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(count, 0, "SQL content authority survived: {name}");
    }
    assert_eq!(
        conn.query_row("SELECT value FROM unrelated_domain_data", [], |r| r
            .get::<_, String>(0))
            .unwrap(),
        "preserve"
    );
    run_migrations(&mut conn).unwrap();
}

#[test]
fn baseline_preserves_trajectory_fts_and_foreign_keys() {
    let mut conn = Connection::open_in_memory().unwrap();
    conn.execute_batch("PRAGMA foreign_keys=ON").unwrap();
    run_migrations(&mut conn).unwrap();
    let count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE name='trajectory_fts'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(count, 1);
    for table in ["memory_candidates", "memory_evidence", "memory_feedback"] {
        let mut stmt = conn
            .prepare(&format!("PRAGMA foreign_key_list({table})"))
            .unwrap();
        let targets: Vec<String> = stmt
            .query_map([], |r| r.get(2))
            .unwrap()
            .map(Result::unwrap)
            .collect();
        assert!(!targets.iter().any(|t| t == "memories"));
    }
}

#[test]
fn search_migration_upgrades_an_existing_baseline_without_rewriting_it() {
    use sha2::{Digest, Sha256};
    let baseline = include_str!("../migrations/0001_exec_db_baseline.sql");
    let mut conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(baseline).unwrap();
    let checksum = format!("{:x}", Sha256::digest(baseline.as_bytes()));
    conn.execute_batch(
        "CREATE TABLE memory_schema_migrations(
        version INTEGER PRIMARY KEY,checksum TEXT NOT NULL,applied_at INTEGER NOT NULL);
        INSERT INTO memory_usage(memory_id,helpful_count) VALUES('preserved',7);",
    )
    .unwrap();
    conn.execute(
        "INSERT INTO memory_schema_migrations VALUES(1,?1,123)",
        [&checksum],
    )
    .unwrap();
    run_migrations(&mut conn).unwrap();
    assert_eq!(
        conn.query_row(
            "SELECT checksum,applied_at FROM memory_schema_migrations WHERE version=1",
            [],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?))
        )
        .unwrap(),
        (checksum, 123)
    );
    assert_eq!(
        conn.query_row(
            "SELECT helpful_count FROM memory_usage WHERE memory_id='preserved'",
            [],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        7
    );
    assert_eq!(
        conn.query_row("SELECT COUNT(*) FROM memory_note_search", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        0
    );
    run_migrations(&mut conn).unwrap();
}
