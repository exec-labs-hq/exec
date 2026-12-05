use super::*;

#[test]
fn bundled_sqlite_has_the_wal_page_size_fix() {
    // The release must link SQLite 3.54.0 or later (RUSTSEC-2026-0459).
    assert!(
        rusqlite::version_number() >= 3_054_000,
        "unexpected bundled SQLite version {}",
        rusqlite::version(),
    );
}

#[test]
fn a_fresh_store_uses_only_production_version_one() {
    let mut db = Connection::open_in_memory().unwrap();
    db.pragma_update(None, "foreign_keys", "ON").unwrap();
    assert_eq!(run(&mut db).unwrap(), [1]);
    assert_eq!(latest_version(), 1);
    assert!(run(&mut db).unwrap().is_empty());
}

#[test]
fn fresh_store_uses_the_audited_shape_and_seeds_builtin_profiles() {
    let store = crate::store::Store::open_in_memory().unwrap();
    let db = store.lock_connection().unwrap();
    assert_eq!(current_version(&db).unwrap(), 1);
    for (table, column) in [
        ("orchestration_workers", "nudged_at_ms"),
        ("orchestration_queued_requests", "spec_sha256"),
        ("orchestration_queued_requests", "role_snapshot_sha256"),
    ] {
        let exists = db
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM pragma_table_info(?1) WHERE name=?2)",
                [table, column],
                |row| row.get::<_, bool>(0),
            )
            .unwrap();
        assert!(!exists, "{table}.{column} exists in the production schema");
    }
    let models: i64 = db
        .query_row(
            "SELECT COUNT(*) FROM model_profiles WHERE user_id IS NULL AND id GLOB 'builtin:*'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(models, 4);
    db.execute(
        "INSERT INTO conversation_search_fts(conversation_search_fts) VALUES('integrity-check')",
        [],
    )
    .unwrap();
}

#[test]
fn old_and_future_schema_histories_are_refused() {
    let mut db = Connection::open_in_memory().unwrap();
    run(&mut db).unwrap();
    assert!(
        db.query_row("SELECT MAX(version) FROM schema_migrations", [], |row| {
            row.get::<_, i64>(0)
        })
        .is_err(),
        "old builds must not read this ledger as their version 1"
    );
    db.execute("UPDATE schema_migrations SET production_version=2", [])
        .unwrap();
    assert!(matches!(
        run(&mut db),
        Err(MigrationError::IncompatibleHistory)
    ));
    db.execute(
        "UPDATE schema_migrations SET production_version=1, checksum='corrupt'",
        [],
    )
    .unwrap();
    assert!(matches!(
        run(&mut db),
        Err(MigrationError::IncompatibleHistory)
    ));
}

#[test]
fn opening_a_legacy_store_leaves_user_data_and_ledger_untouched() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("exec.db");
    let db = Connection::open(&path).unwrap();
    db.execute_batch(
        "CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL);
         INSERT INTO schema_migrations VALUES(1, 123);
         CREATE TABLE user_data(content TEXT);
         INSERT INTO user_data VALUES('keep me');",
    )
    .unwrap();
    drop(db);
    let before = std::fs::read(&path).unwrap();
    for version in [1, 83] {
        let db = Connection::open(&path).unwrap();
        db.execute("UPDATE schema_migrations SET version=?1", [version])
            .unwrap();
        drop(db);
        let original = std::fs::read(&path).unwrap();
        assert!(matches!(
            preflight(&path),
            Err(MigrationPreflightError::Database(MigrationError::UnsupportedLegacy {
                version: actual,
            })) if actual == version
        ));
        assert!(crate::store::Store::open(&path).is_err());
        assert_eq!(std::fs::read(&path).unwrap(), original);
    }
    assert_ne!(std::fs::read(&path).unwrap(), before);
}

#[test]
fn initialization_preserves_the_independent_memory_schema() {
    let mut db = Connection::open_in_memory().unwrap();
    db.execute_batch(
        "CREATE TABLE memory_schema_migrations(version INTEGER PRIMARY KEY, checksum TEXT, applied_at INTEGER);
         INSERT INTO memory_schema_migrations VALUES(1, 'memory-v1', 123);
         CREATE TABLE memory_owned_test(data TEXT NOT NULL);
         INSERT INTO memory_owned_test VALUES('keep me');",
    )
    .unwrap();
    assert_eq!(run(&mut db).unwrap(), [1]);
    let memory: (String, String) = db
        .query_row(
            "SELECT checksum, data FROM memory_schema_migrations, memory_owned_test",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(memory, ("memory-v1".into(), "keep me".into()));
    assert!(run(&mut db).unwrap().is_empty());
}

#[test]
fn insufficient_space_leaves_an_absent_database_uncreated() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("exec.db");
    assert!(matches!(
        preflight::check_available_space(&path, 0, &MigrationControl::uncontrolled()),
        Err(MigrationPreflightError::InsufficientSpace { .. })
    ));
    assert!(!path.exists());
}

#[test]
fn cancelling_during_verification_rolls_back_the_whole_new_schema() {
    let mut db = Connection::open_in_memory().unwrap();
    let cancelled = Arc::new(AtomicBool::new(false));
    let token = cancelled.clone();
    let control = MigrationControl::new(
        cancelled,
        Arc::new(move |phase| {
            if phase == MigrationPhase::VerifyingUpdate {
                token.store(true, Ordering::Release);
            }
        }),
    );
    assert!(run_controlled(&mut db, &control).is_err());
    assert_eq!(current_version(&db).unwrap(), 0);
    assert_eq!(run(&mut db).unwrap(), [1]);
}
