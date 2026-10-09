//! Durable replay and checked-target regression tests against file authority.
use exec_memory_protocol::{Actor, MemoryDraft, MemoryScopeKind, RawDraft, Via};
use exec_memoryd::db::{
    self,
    queries_memory::{create, get_memory, update_checked_operation},
    write_operations,
};
use rusqlite::Connection;

fn fixture() -> (tempfile::TempDir, Connection) {
    let dir = tempfile::tempdir().unwrap();
    let notes = dir.path().join("notes");
    let recovery = dir.path().join("recovery");
    std::fs::create_dir(&notes).unwrap();
    std::fs::create_dir(&recovery).unwrap();
    let mut conn = Connection::open(dir.path().join("exec.db")).unwrap();
    db::run_runtime_migrations(&mut conn).unwrap();
    db::note_runtime::configure(&conn, &notes, &recovery).unwrap();
    (dir, conn)
}
fn draft(title: &str, body: &str) -> MemoryDraft {
    MemoryDraft::tidy(RawDraft {
        title: title.into(),
        lines: vec![body.into()],
        labels: vec![],
        applies_when: None,
        refs: vec![],
        scope_kind: MemoryScopeKind::UserGlobal,
        scope_id: None,
    })
    .unwrap()
}
#[test]
fn operation_identifier_cannot_be_reused_for_another_request() {
    let (_dir, conn) = fixture();
    let original = create(
        &conn,
        &draft("Original", "First fact"),
        &Actor::user(),
        Via::Ui,
        None,
        None,
    )
    .unwrap();
    let reference = original.read_ref.as_ref().unwrap();
    update_checked_operation(
        &conn,
        &original.id,
        &draft("First edit", "First fact"),
        Some(reference),
        &Actor::user(),
        Via::Ui,
        Some("edit-1"),
    )
    .unwrap();
    assert!(update_checked_operation(
        &conn,
        &original.id,
        &draft("Another edit", "Different fact"),
        Some(reference),
        &Actor::user(),
        Via::Ui,
        Some("edit-1")
    )
    .is_err());
    assert_eq!(
        get_memory(&conn, &original.id, None).unwrap().title,
        "First edit"
    );
}
#[test]
fn publication_before_receipt_is_recovered_once() {
    let (_dir, mut conn) = fixture();
    let original = create(
        &conn,
        &draft("Original", "First fact"),
        &Actor::user(),
        Via::Ui,
        None,
        None,
    )
    .unwrap();
    conn.execute_batch("CREATE TRIGGER stop_receipt BEFORE INSERT ON memory_operation_receipts BEGIN SELECT RAISE(ABORT,'injected receipt crash'); END").unwrap();
    assert!(update_checked_operation(
        &conn,
        &original.id,
        &draft("Updated", "Second fact"),
        original.read_ref.as_ref(),
        &Actor::user(),
        Via::Ui,
        Some("edit-recover")
    )
    .is_err());
    assert_eq!(get_memory(&conn, &original.id, None).unwrap().revision, 2);
    conn.execute_batch("DROP TRIGGER stop_receipt").unwrap();
    write_operations::recover_pending(&mut conn).unwrap();
    write_operations::recover_pending(&mut conn).unwrap();
    let updated = get_memory(&conn, &original.id, None).unwrap();
    assert_eq!(updated.revision, 2);
    assert_eq!(updated.body, "Second fact");
    let count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM memory_operation_receipts WHERE operation_id='edit-recover'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(count, 1);
}
#[test]
fn same_revision_external_edit_invalidates_write() {
    let (_dir, conn) = fixture();
    let original = create(
        &conn,
        &draft("Original", "First fact"),
        &Actor::user(),
        Via::Ui,
        None,
        None,
    )
    .unwrap();
    let path = original.path.as_ref().unwrap();
    let bytes = std::fs::read_to_string(path).unwrap();
    std::fs::write(path, bytes.replace("First fact", "External editor fact")).unwrap();
    assert!(update_checked_operation(
        &conn,
        &original.id,
        &draft("Changed", "Replacement"),
        original.read_ref.as_ref(),
        &Actor::user(),
        Via::Ui,
        Some("stale-edit")
    )
    .is_err());
    assert!(std::fs::read_to_string(path)
        .unwrap()
        .contains("External editor fact"));
}

fn project(dir: &tempfile::TempDir, conn: &Connection) -> (String, String) {
    let root = dir.path().join("checkout");
    std::fs::create_dir(&root).unwrap();
    assert!(std::process::Command::new("git")
        .args(["init", "--quiet"])
        .arg(&root)
        .status()
        .unwrap()
        .success());
    let root = root.canonicalize().unwrap().to_string_lossy().into_owned();
    let id = exec_memoryd::scope::resolve_memory_scope(&root).unwrap();
    exec_memoryd::projects::register_project_root(conn, &id, &root).unwrap();
    (id, root)
}
#[test]
fn checked_scope_move_preserves_identity_and_replays_receipt() {
    let (dir, conn) = fixture();
    let (project, root) = project(&dir, &conn);
    let original = create(
        &conn,
        &draft("Move me", "A portable fact"),
        &Actor::user(),
        Via::Ui,
        None,
        None,
    )
    .unwrap();
    let mut destination = draft("Move me", "A portable fact");
    destination.scope_kind = MemoryScopeKind::Project;
    destination.scope_id = Some(project.clone());
    let moved = update_checked_operation(
        &conn,
        &original.id,
        &destination,
        original.read_ref.as_ref(),
        &Actor::user(),
        Via::Ui,
        Some("move-project"),
    )
    .unwrap();
    assert_eq!(moved.id, original.id);
    assert_eq!(moved.revision, 2);
    assert!(!std::path::Path::new(original.path.as_ref().unwrap()).exists());
    assert!(moved.path.as_ref().unwrap().starts_with(&root));
    let retry = update_checked_operation(
        &conn,
        &original.id,
        &destination,
        original.read_ref.as_ref(),
        &Actor::user(),
        Via::Ui,
        Some("move-project"),
    )
    .unwrap();
    assert_eq!(retry.revision, 2);
}
#[test]
fn interrupted_move_preserves_external_source_and_does_not_block_readiness() {
    let (dir, mut conn) = fixture();
    let (project, _) = project(&dir, &conn);
    let original = create(
        &conn,
        &draft("Move conflict", "Original source fact"),
        &Actor::user(),
        Via::Ui,
        None,
        None,
    )
    .unwrap();
    let mut destination = draft("Move conflict", "Original source fact");
    destination.scope_kind = MemoryScopeKind::Project;
    destination.scope_id = Some(project.clone());
    conn.execute_batch("CREATE TRIGGER stop_move BEFORE UPDATE OF stage ON memory_write_operations WHEN NEW.operation_id='move-conflict' AND NEW.stage=1 BEGIN SELECT RAISE(ABORT,'injected move crash'); END").unwrap();
    assert!(update_checked_operation(
        &conn,
        &original.id,
        &destination,
        original.read_ref.as_ref(),
        &Actor::user(),
        Via::Ui,
        Some("move-conflict")
    )
    .is_err());
    let source = original.path.as_ref().unwrap();
    let bytes = std::fs::read_to_string(source).unwrap();
    std::fs::write(
        source,
        bytes.replace("Original source fact", "External source fact"),
    )
    .unwrap();
    conn.execute_batch("DROP TRIGGER stop_move").unwrap();
    write_operations::recover_pending(&mut conn).unwrap();
    assert!(std::fs::read_to_string(source)
        .unwrap()
        .contains("External source fact"));
    assert_eq!(
        get_memory(&conn, &original.id, Some(&project))
            .unwrap()
            .body,
        "Original source fact"
    );
    let state: String = conn
        .query_row(
            "SELECT state FROM memory_write_operations WHERE operation_id='move-conflict'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(state, "conflict");
    create(
        &conn,
        &draft("Unrelated", "This can still be saved"),
        &Actor::user(),
        Via::Ui,
        None,
        None,
    )
    .unwrap();
}
#[test]
fn repeated_confirmation_has_one_counter_and_audit_event() {
    let (_dir, conn) = fixture();
    let original = create(
        &conn,
        &draft("Confirm", "One fact"),
        &Actor::user(),
        Via::Ui,
        None,
        None,
    )
    .unwrap();
    for _ in 0..2 {
        db::queries_memory_intake::audit_memory(
            &conn,
            &original.id,
            exec_memory_protocol::EventAction::Confirmed,
            &Actor::user(),
            Via::Ui,
            "confirm-once",
            write_operations::Effects::default(),
        )
        .unwrap();
    }
    assert_eq!(
        get_memory(&conn, &original.id, None)
            .unwrap()
            .confirmed_count,
        1
    );
    let count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM memory_audit_events WHERE operation_id='confirm-once'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(count, 1);
}
