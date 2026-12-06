use super::*;
use exec_memory_protocol::{Actor, MemoryDraft, MemoryScopeKind, MemoryStatus, RawDraft, Via};
use std::{
    fs,
    os::unix::fs::{symlink, PermissionsExt},
};
fn draft() -> MemoryDraft {
    MemoryDraft::tidy(RawDraft {
        title: "Use pnpm".into(),
        lines: vec!["Use pnpm for this repository".into()],
        labels: vec!["build".into()],
        applies_when: None,
        refs: vec![],
        scope_kind: MemoryScopeKind::UserGlobal,
        scope_id: None,
    })
    .unwrap()
}
fn setup() -> (tempfile::TempDir, NoteStore, Lane) {
    let temp = tempfile::tempdir().unwrap();
    let store = NoteStore::new(&temp.path().join("notes"), &temp.path().join("recovery")).unwrap();
    let lane = store.personal_lane().unwrap();
    (temp, store, lane)
}
#[test]
fn checked_write_detects_same_revision_size_and_timestamp_hand_edit() {
    let (_temp, store, lane) = setup();
    let first = store
        .create(&lane, &draft(), &Actor::user(), Via::Ui, None)
        .unwrap();
    let metadata = fs::metadata(&first.path).unwrap();
    fs::write(
        &first.path,
        fs::read_to_string(&first.path)
            .unwrap()
            .replace("pnpm", "yarn"),
    )
    .unwrap();
    fs::File::open(&first.path)
        .unwrap()
        .set_times(fs::FileTimes::new().set_modified(metadata.modified().unwrap()))
        .unwrap();
    assert_eq!(fs::metadata(&first.path).unwrap().len(), metadata.len());
    assert!(matches!(
        store.update(&lane, &first.read_ref, &draft(), &Actor::user(), Via::Ui),
        Err(NoteError::Conflict { .. })
    ));
    assert!(fs::read_to_string(&first.path).unwrap().contains("yarn"));
    let current = store.get(&lane, &first.note.id).unwrap();
    assert_eq!(current.note.revision, first.note.revision);
    assert_ne!(current.read_ref.content_hash, first.read_ref.content_hash);
}
#[test]
fn private_modes_path_checks_and_pinned_root_tokens() {
    let (temp, store, lane) = setup();
    let first = store
        .create(&lane, &draft(), &Actor::user(), Via::Ui, None)
        .unwrap();
    assert_eq!(
        fs::metadata(lane.path()).unwrap().permissions().mode() & 0o777,
        0o700
    );
    assert_eq!(
        fs::metadata(&first.path).unwrap().permissions().mode() & 0o777,
        0o600
    );
    assert!(store.read_path(&lane, "../outside.md").is_err());
    symlink(&first.path, lane.path().join("evil.md")).unwrap();
    assert!(store.read_path(&lane, "evil.md").is_err());
    let root = temp.path().join("project");
    fs::create_dir(&root).unwrap();
    fs::create_dir(root.join(".git")).unwrap();
    symlink(lane.path(), root.join(".exec")).unwrap();
    assert!(store.project_lane(&root).is_err());
    fs::rename(lane.path(), lane.path().with_extension("old")).unwrap();
    fs::create_dir(lane.path()).unwrap();
    assert!(matches!(
        store.resolve_read(&first.read_ref),
        Err(NoteError::Conflict { .. })
    ));
}
#[test]
fn status_write_preserves_hand_edited_unknown_fields() {
    let (_temp, store, lane) = setup();
    let first = store
        .create(&lane, &draft(), &Actor::user(), Via::Ui, None)
        .unwrap();
    fs::write(
        &first.path,
        fs::read_to_string(&first.path)
            .unwrap()
            .replace("---\nUse", "custom: keep this value\n---\nUse"),
    )
    .unwrap();
    let current = store.get(&lane, &first.note.id).unwrap();
    let archived = store
        .set_status(
            &lane,
            &current.read_ref,
            MemoryStatus::Archived,
            None,
            &Actor::user(),
            Via::Ui,
        )
        .unwrap();
    assert_eq!(archived.note.revision, 2);
    assert_eq!(
        archived.note.unknown_fields,
        vec![("custom".into(), "keep this value".into())]
    );
    let index = fs::read_to_string(lane.path().join("MEMORY.md")).unwrap();
    assert!(index
        .split("## Archived - skip")
        .nth(1)
        .unwrap()
        .contains("Use pnpm"));
}
#[test]
fn catalog_keeps_archived_entries_beyond_the_rank_cap() {
    let (_temp, store, lane) = setup();
    for index in 0..2005 {
        let mut note = super::tests_format::fixture();
        note.scope = NoteScope::Personal;
        note.id = format!("mem_{:08x}-d086-4870-abc6-725251e8a263", index);
        if index == 0 {
            note.status = MemoryStatus::Archived;
            note.archived_at = Some(note.updated.clone());
        }
        fs::write(lane.path().join(note.filename()), render(&note).unwrap()).unwrap();
    }
    let catalog = store.catalog(&lane).unwrap();
    assert!(catalog.complete);
    assert_eq!(catalog.entries.len(), 2005);
    assert_eq!(catalog.ranked_entries().len(), 2000);
    assert_eq!(
        catalog
            .entries
            .iter()
            .filter(|e| e.note.status == MemoryStatus::Archived)
            .count(),
        1
    );
    assert!(store
        .get(&lane, "mem_00000000-d086-4870-abc6-725251e8a263")
        .is_ok());
}
#[test]
fn catalog_scan_stops_at_its_budget_and_reports_incomplete() {
    let (_temp, store, lane) = setup();
    for index in 0..20 {
        let mut note = super::tests_format::fixture();
        note.scope = NoteScope::Personal;
        note.id = format!("mem_{:08x}-d086-4870-abc6-725251e8a263", index);
        fs::write(lane.path().join(note.filename()), render(&note).unwrap()).unwrap();
    }
    store.set_scan_budget(std::time::Duration::ZERO);
    let cut = store.catalog(&lane).unwrap();
    assert!(
        !cut.complete,
        "a spent budget must not claim a full catalog"
    );
    assert!(cut.entries.len() < 20);
    store.set_scan_budget(std::time::Duration::from_secs(60));
    let full = store.catalog(&lane).unwrap();
    assert!(full.complete);
    assert_eq!(full.entries.len(), 20);
}
#[test]
fn duplicate_id_or_unreadable_file_blocks_dedupe_writes() {
    let (_temp, store, lane) = setup();
    let first = store
        .create(&lane, &draft(), &Actor::user(), Via::Ui, None)
        .unwrap();
    fs::copy(
        &first.path,
        lane.path()
            .join(format!("copy-{}.md", &first.note.id[4..12])),
    )
    .unwrap();
    let catalog = store.catalog(&lane).unwrap();
    assert!(!catalog.complete);
    assert_eq!(catalog.unreadable.len(), 2);
    assert!(matches!(
        store.create(&lane, &draft(), &Actor::user(), Via::Ui, None),
        Err(NoteError::IncompleteCatalog)
    ));
}
