//! A person can explicitly retry a conflicted operation after restoring checked bytes.
use exec_memory_protocol::{Actor, MemoryDraft, MemoryScopeKind, RawDraft, Via};
use exec_memoryd::db::{self, queries_memory, write_operations};
use rusqlite::Connection;

fn draft() -> MemoryDraft {
    MemoryDraft::tidy(RawDraft {
        title: "Recover a move".into(),
        lines: vec!["Original checked fact".into()],
        labels: vec![],
        applies_when: None,
        refs: vec![],
        scope_kind: MemoryScopeKind::UserGlobal,
        scope_id: None,
    })
    .unwrap()
}

#[test]
fn explicit_retry_requires_all_restored_bytes_and_completes_once() {
    let dir = tempfile::tempdir().unwrap();
    let notes = dir.path().join("notes");
    let recovery = dir.path().join("recovery");
    let checkout = dir.path().join("checkout");
    for path in [&notes, &recovery, &checkout] {
        std::fs::create_dir(path).unwrap();
    }
    assert!(std::process::Command::new("git")
        .args(["init", "--quiet"])
        .arg(&checkout)
        .status()
        .unwrap()
        .success());
    let root = checkout
        .canonicalize()
        .unwrap()
        .to_string_lossy()
        .into_owned();
    let project = exec_memoryd::scope::resolve_memory_scope(&root).unwrap();
    let mut conn = Connection::open(dir.path().join("exec.db")).unwrap();
    db::run_migrations(&mut conn).unwrap();
    db::note_runtime::configure(&conn, &notes, &recovery).unwrap();
    exec_memoryd::projects::register_project_root(&conn, &project, &root).unwrap();
    let original =
        queries_memory::create(&conn, &draft(), &Actor::user(), Via::Ui, None, None).unwrap();
    let source = original.path.as_ref().unwrap();
    let original_bytes = std::fs::read(source).unwrap();
    let mut destination = draft();
    destination.scope_kind = MemoryScopeKind::Project;
    destination.scope_id = Some(project.clone());
    let retry = |conn: &Connection| {
        queries_memory::update_checked_operation(
            conn,
            &original.id,
            &destination,
            original.read_ref.as_ref(),
            &Actor::user(),
            Via::Ui,
            Some("recover-explicit"),
        )
    };
    conn.execute_batch("CREATE TRIGGER stop_move BEFORE UPDATE OF stage ON memory_write_operations WHEN NEW.operation_id='recover-explicit' AND NEW.stage=1 BEGIN SELECT RAISE(ABORT,'injected move crash'); END").unwrap();
    assert!(retry(&conn).is_err());
    conn.execute_batch("DROP TRIGGER stop_move").unwrap();
    std::fs::write(
        source,
        String::from_utf8(original_bytes.clone())
            .unwrap()
            .replace("Original checked fact", "A person's newer source fact"),
    )
    .unwrap();
    write_operations::recover_pending(&mut conn).unwrap();
    assert!(
        retry(&conn).is_err(),
        "Changed checked bytes must remain blocked"
    );
    let moved = queries_memory::get_memory(&conn, &original.id, Some(&project)).unwrap();
    let destination_path = moved.path.as_ref().unwrap();
    let intended = std::fs::read(destination_path).unwrap();
    std::fs::write(source, &original_bytes).unwrap();
    std::fs::write(
        destination_path,
        String::from_utf8(intended.clone())
            .unwrap()
            .replace("Original checked fact", "A person's newer destination fact"),
    )
    .unwrap();
    assert!(
        retry(&conn).is_err(),
        "Every earlier publication must also be checked"
    );
    std::fs::write(destination_path, intended).unwrap();
    write_operations::recover_pending(&mut conn).unwrap();
    assert!(
        std::path::Path::new(source).exists(),
        "Startup must not resolve a conflict"
    );
    let completed = retry(&conn).expect("The same explicit request can resume restored files");
    assert_eq!(completed.revision, 2);
    assert!(!std::path::Path::new(source).exists());
    assert_eq!(retry(&conn).unwrap().revision, 2);
    let count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM memory_operation_receipts WHERE operation_id='recover-explicit'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(count, 1);
}

#[test]
fn unreadable_external_edit_after_publication_blocks_runtime_receipt() {
    let dir = tempfile::tempdir().unwrap();
    let notes = dir.path().join("notes");
    let recovery = dir.path().join("recovery");
    std::fs::create_dir(&notes).unwrap();
    std::fs::create_dir(&recovery).unwrap();
    let mut conn = Connection::open_in_memory().unwrap();
    db::run_migrations(&mut conn).unwrap();
    db::note_runtime::configure(&conn, &notes, &recovery).unwrap();
    let original =
        queries_memory::create(&conn, &draft(), &Actor::user(), Via::Ui, None, None).unwrap();
    conn.execute_batch("CREATE TRIGGER stop_receipt BEFORE INSERT ON memory_operation_receipts WHEN NEW.operation_id='unreadable-replay' BEGIN SELECT RAISE(ABORT,'injected receipt crash'); END").unwrap();
    let mut changed = draft();
    changed.lines = vec!["The intended edit".into()];
    assert!(queries_memory::update_checked_operation(
        &conn,
        &original.id,
        &changed,
        original.read_ref.as_ref(),
        &Actor::user(),
        Via::Ui,
        Some("unreadable-replay")
    )
    .is_err());
    conn.execute_batch("DROP TRIGGER stop_receipt").unwrap();
    let path = original.path.as_ref().unwrap();
    std::fs::write(path, b"A person's unfinished markdown edit").unwrap();
    write_operations::recover_pending(&mut conn).unwrap();
    assert_eq!(
        std::fs::read(path).unwrap(),
        b"A person's unfinished markdown edit"
    );
    let (state,receipts):(String,i64)=conn.query_row(
        "SELECT state,(SELECT COUNT(*) FROM memory_operation_receipts WHERE operation_id='unreadable-replay') FROM memory_write_operations WHERE operation_id='unreadable-replay'",
        [],|row|Ok((row.get(0)?,row.get(1)?)),
    ).unwrap();
    assert_eq!(
        state, "conflict",
        "Published bytes must be rechecked before runtime effects"
    );
    assert_eq!(receipts, 0);
}
