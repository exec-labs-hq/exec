//! Recovery repairs generated indexes even when authoritative bytes already changed.
use exec_memory_protocol::{Actor, MemoryDraft, MemoryScopeKind, RawDraft, Via};
use exec_memoryd::db::{self, queries_memory, write_operations};
use rusqlite::Connection;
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
fn draft(title: &str) -> MemoryDraft {
    MemoryDraft::tidy(RawDraft {
        title: title.into(),
        lines: vec!["One checked fact".into()],
        labels: vec![],
        applies_when: None,
        refs: vec![],
        scope_kind: MemoryScopeKind::UserGlobal,
        scope_id: None,
    })
    .unwrap()
}
fn interrupt_index(path: &str) -> (std::path::PathBuf, Vec<u8>) {
    let index = std::path::Path::new(path)
        .parent()
        .unwrap()
        .join("MEMORY.md");
    let old = std::fs::read(&index).unwrap();
    std::fs::remove_file(&index).unwrap();
    std::fs::create_dir(&index).unwrap();
    (index, old)
}
fn restore_stale_index(index: &std::path::Path, old: &[u8]) {
    std::fs::remove_dir(index).unwrap();
    std::fs::write(index, old).unwrap();
}
#[test]
fn recovery_rebuilds_index_after_prior_publication_rebuild_failed() {
    let (_root, mut conn) = fixture();
    let original = queries_memory::create(
        &conn,
        &draft("Old title"),
        &Actor::user(),
        Via::Ui,
        None,
        None,
    )
    .unwrap();
    let (index, old) = interrupt_index(original.path.as_ref().unwrap());
    assert!(queries_memory::update_checked_operation(
        &conn,
        &original.id,
        &draft("Recovered title"),
        original.read_ref.as_ref(),
        &Actor::user(),
        Via::Ui,
        Some("index-publication")
    )
    .is_err());
    assert_eq!(
        queries_memory::get_memory(&conn, &original.id, None)
            .unwrap()
            .title,
        "Recovered title"
    );
    restore_stale_index(&index, &old);
    write_operations::recover_pending(&mut conn).unwrap();
    let text = std::fs::read_to_string(index).unwrap();
    assert!(
        text.contains("Recovered title"),
        "Replay must repair the stale generated index"
    );
    assert!(!text.contains("Old title"));
    assert!(write_operations::receipt(&conn, "index-publication")
        .unwrap()
        .is_some());
}
#[test]
fn recovery_rebuilds_source_index_after_prior_removal_rebuild_failed() {
    let (root, mut conn) = fixture();
    let checkout = root.path().join("checkout");
    std::fs::create_dir(&checkout).unwrap();
    assert!(std::process::Command::new("git")
        .args(["init", "--quiet"])
        .arg(&checkout)
        .status()
        .unwrap()
        .success());
    let path = checkout
        .canonicalize()
        .unwrap()
        .to_string_lossy()
        .into_owned();
    let project = exec_memoryd::scope::resolve_memory_scope(&path).unwrap();
    exec_memoryd::projects::register_project_root(&conn, &project, &path).unwrap();
    let original = queries_memory::create(
        &conn,
        &draft("Moved fact"),
        &Actor::user(),
        Via::Ui,
        None,
        None,
    )
    .unwrap();
    let (index, old) = interrupt_index(original.path.as_ref().unwrap());
    let mut destination = draft("Moved fact");
    destination.scope_kind = MemoryScopeKind::Project;
    destination.scope_id = Some(project);
    assert!(queries_memory::update_checked_operation(
        &conn,
        &original.id,
        &destination,
        original.read_ref.as_ref(),
        &Actor::user(),
        Via::Ui,
        Some("index-removal")
    )
    .is_err());
    assert!(!std::path::Path::new(original.path.as_ref().unwrap()).exists());
    restore_stale_index(&index, &old);
    write_operations::recover_pending(&mut conn).unwrap();
    assert!(
        !std::fs::read_to_string(index)
            .unwrap()
            .contains("Moved fact"),
        "An absent source still requires its index to be rebuilt"
    );
    let receipt = write_operations::receipt(&conn, "index-removal")
        .unwrap()
        .unwrap();
    assert_eq!(receipt.revision, 2);
}
