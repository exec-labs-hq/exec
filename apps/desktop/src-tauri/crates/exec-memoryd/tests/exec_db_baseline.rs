//! The memory runtime owns a separate ledger and never SQL memory content.

use exec_memoryd::db::{
    migrate::MigrationError, queries_judgment, run_runtime_migrations as run_migrations,
    run_runtime_migrations_with,
};
use exec_memoryd::queue::lease::{lease_next_job, QueueLane};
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
        1
    );
    for name in [
        "memories",
        "memory_events",
        "memory_fts",
        "memory_scope_aliases",
        "ingest_gaps",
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
fn production_baseline_keeps_current_feedback_usage_and_queue_paths() {
    let mut conn = exec_memoryd::db::open::open_connection(":memory:".as_ref()).unwrap();
    run_runtime_migrations_with(&mut conn, false).unwrap();
    for (table, obsolete) in [
        ("memory_feedback", "context_fingerprint"),
        ("sync_queue", "payload_ref"),
        ("judge_usage", "search_calls"),
    ] {
        let found: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM pragma_table_info(?1) WHERE name=?2",
                [table, obsolete],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(found, 0, "{table}.{obsolete}");
    }
    conn.execute_batch(
        "INSERT INTO memory_feedback(id,memory_id,rating,note,created_at,author)
         VALUES('feedback','memory','helpful','kept',10,'person');
         INSERT INTO sources(id,harness_id,source_kind,root_fingerprint,created_at,updated_at)
         VALUES('source','codex','native','fingerprint',10,10);
         INSERT INTO sync_queue(id,work_kind,source_id,reason,created_at,updated_at)
         VALUES('job','reconcile_source','source','kept',10,11);",
    )
    .unwrap();
    run_runtime_migrations_with(&mut conn, false).unwrap();
    queries_judgment::record_call(&conn).unwrap();
    let job = lease_next_job(&mut conn, "worker", 10, QueueLane::Sync)
        .unwrap()
        .unwrap();
    assert_eq!(job.id, "job");
    assert_eq!(job.created_at, 10);
    assert_eq!(job.status, "leased");
    let rating: String = conn
        .query_row(
            "SELECT rating FROM memory_feedback WHERE id='feedback'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(rating, "helpful");
}

#[test]
fn development_receipts_refuse_to_reset_or_add_memory_schema() {
    let mut conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(
        "CREATE TABLE memory_schema_migrations(
           version INTEGER PRIMARY KEY,checksum TEXT NOT NULL,applied_at INTEGER NOT NULL);
         INSERT INTO memory_schema_migrations VALUES
           (1,'4fda64294e34b554b7de05ab4656bc548164de344b34da62ca34b41e1412d973',15),
           (5,'6c173fa5df6c62ee241ef00bbb5960903125d15215f3e138a839ed63efcdd073',16);
         CREATE TABLE memory_feedback(rating TEXT);
         INSERT INTO memory_feedback VALUES('helpful');",
    )
    .unwrap();
    assert!(matches!(
        run_runtime_migrations_with(&mut conn, true),
        Err(MigrationError::ResetRequired)
    ));
    let preserved: (String, i64, i64) = conn
        .query_row(
            "SELECT rating,(SELECT MAX(version) FROM memory_schema_migrations),
                 (SELECT COUNT(*) FROM sqlite_schema WHERE name='trajectory_search_state')
             FROM memory_feedback",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .unwrap();
    assert_eq!(preserved, ("helpful".into(), 5, 0));
}
