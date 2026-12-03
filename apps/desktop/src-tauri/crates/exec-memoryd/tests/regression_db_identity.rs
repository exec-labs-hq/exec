//! An open runtime ledger must not silently switch to a replacement pathname.
use exec_memory_protocol::MemoryProtocolError;
use exec_memoryd::db::{self, DbHandle};
use rusqlite::Connection;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};

#[tokio::test]
async fn replacing_exec_db_refuses_reader_and_writer_callbacks() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("exec.db");
    let db = DbHandle::open(&path).unwrap();
    db.with_write(|conn| {
        db::run_migrations(conn).map_err(|e| MemoryProtocolError::Internal(e.to_string()))
    })
    .await
    .unwrap();
    std::fs::rename(&path, root.path().join("original.db")).unwrap();
    let replacement = Connection::open(&path).unwrap();
    replacement.execute_batch("CREATE TABLE replacement_marker(value TEXT);INSERT INTO replacement_marker VALUES('another database')").unwrap();
    drop(replacement);
    let ran = Arc::new(AtomicBool::new(false));
    let callback = ran.clone();
    let result = db
        .with_read(move |_| {
            callback.store(true, Ordering::SeqCst);
            Ok(())
        })
        .await;
    assert!(
        result.is_err(),
        "reader attached a replacement runtime ledger"
    );
    assert!(!ran.load(Ordering::SeqCst));
    let callback = ran.clone();
    let result = db
        .with_write(move |_| {
            callback.store(true, Ordering::SeqCst);
            Ok(())
        })
        .await;
    assert!(
        result.is_err(),
        "writer callback ran after its ledger was replaced"
    );
    assert!(!ran.load(Ordering::SeqCst));
    assert!(db.open_reader().is_err());
}

#[test]
fn runtime_sql_writer_contention_is_bounded_and_preserves_both_ledgers() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("exec.db");
    let mut memory = db::open::open_connection(&path).unwrap();
    memory.execute_batch("CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY,checksum TEXT NOT NULL,applied_at INTEGER NOT NULL);INSERT INTO schema_migrations VALUES(65,'exec-domain-checksum',1);CREATE TABLE unrelated_domain_data(value TEXT)").unwrap();
    db::run_migrations(&mut memory).unwrap();
    let domain = db::open::open_connection(&path).unwrap();
    domain
        .execute_batch("BEGIN IMMEDIATE;INSERT INTO unrelated_domain_data VALUES('domain commit')")
        .unwrap();
    memory
        .busy_timeout(std::time::Duration::from_millis(75))
        .unwrap();
    let start = std::time::Instant::now();
    assert!(memory
        .execute("INSERT INTO memory_usage(memory_id) VALUES('mem_busy')", [])
        .is_err());
    assert!(start.elapsed() < std::time::Duration::from_secs(1));
    domain.execute_batch("COMMIT").unwrap();
    memory
        .execute(
            "INSERT INTO memory_usage(memory_id) VALUES('mem_after')",
            [],
        )
        .unwrap();
    assert_eq!(
        memory
            .query_row(
                "SELECT checksum FROM schema_migrations WHERE version=65",
                [],
                |r| r.get::<_, String>(0)
            )
            .unwrap(),
        "exec-domain-checksum"
    );
    assert_eq!(
        domain
            .query_row("SELECT COUNT(*) FROM memory_schema_migrations", [], |r| r
                .get::<_, i64>(
                0
            ))
            .unwrap(),
        1
    );
    assert_eq!(
        domain
            .query_row("SELECT COUNT(*) FROM unrelated_domain_data", [], |r| r
                .get::<_, i64>(0))
            .unwrap(),
        1
    );
}
