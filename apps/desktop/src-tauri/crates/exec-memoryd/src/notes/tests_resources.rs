use super::*;
use exec_memory_protocol::{Actor, MemoryDraft, MemoryScopeKind, RawDraft, Via};
use std::{fs, os::unix::fs::PermissionsExt, sync::Arc, time::Instant};

#[test]
fn inactive_store_eviction_does_not_evict_active_tokens() {
    let temp = tempfile::tempdir().unwrap();
    let active = NoteStore::shared(
        &temp.path().join("active-notes"),
        &temp.path().join("active-recovery"),
    )
    .unwrap();
    for index in 0..50 {
        let root = temp.path().join(format!("fixture-{index}"));
        drop(NoteStore::shared(&root.join("notes"), &root.join("recovery")).unwrap());
    }
    let again = NoteStore::shared(
        &temp.path().join("active-notes"),
        &temp.path().join("active-recovery"),
    )
    .unwrap();
    assert!(Arc::ptr_eq(&active, &again));
}

#[test]
fn replaced_configured_root_cannot_escape_the_original_writer_fence() {
    let temp = tempfile::tempdir().unwrap();
    let notes = temp.path().join("notes");
    let store = NoteStore::new(&notes, &temp.path().join("recovery")).unwrap();
    store.personal_lane().unwrap();
    fs::rename(&notes, temp.path().join("original-notes")).unwrap();
    fs::create_dir(&notes).unwrap();
    assert!(store.personal_lane().is_err());
    assert!(!notes.join("personal").exists());
}

#[test]
fn private_creation_restricts_new_ancestors_without_changing_existing_parents() {
    let temp = tempfile::tempdir().unwrap();
    fs::set_permissions(temp.path(), fs::Permissions::from_mode(0o755)).unwrap();
    NoteStore::new(
        &temp.path().join("new/private/notes"),
        &temp.path().join("new/private/recovery"),
    )
    .unwrap();
    for relative in [
        "new",
        "new/private",
        "new/private/notes",
        "new/private/recovery",
    ] {
        assert_eq!(
            fs::metadata(temp.path().join(relative))
                .unwrap()
                .permissions()
                .mode()
                & 0o777,
            0o700
        );
    }
    assert_eq!(
        fs::metadata(temp.path()).unwrap().permissions().mode() & 0o777,
        0o755
    );
}

#[test]
fn project_edits_preserve_repository_file_permissions_and_refuse_hardlinks() {
    let temp = tempfile::tempdir().unwrap();
    fs::create_dir(temp.path().join(".git")).unwrap();
    let store = NoteStore::new(&temp.path().join("notes"), &temp.path().join("recovery")).unwrap();
    let lane = store.project_lane(temp.path()).unwrap();
    let mut draft = MemoryDraft::tidy(RawDraft {
        title: "Workflow".into(),
        lines: vec!["Run checks".into()],
        labels: vec![],
        applies_when: None,
        refs: vec![],
        scope_kind: MemoryScopeKind::Project,
        scope_id: Some("proj_fixture".into()),
    })
    .unwrap();
    let initial = store
        .create(&lane, &draft, &Actor::user(), Via::Ui, None)
        .unwrap();
    fs::set_permissions(&initial.path, fs::Permissions::from_mode(0o664)).unwrap();
    draft.lines = vec!["Run focused checks".into()];
    let edited = store
        .update(&lane, &initial.read_ref, &draft, &Actor::user(), Via::Ui)
        .unwrap();
    assert_eq!(
        fs::metadata(&edited.path).unwrap().permissions().mode() & 0o777,
        0o664
    );
    fs::hard_link(&edited.path, temp.path().join("outside.md")).unwrap();
    assert!(store
        .read_path(&lane, edited.path.file_name().unwrap().to_str().unwrap())
        .is_err());
}

#[test]
fn warm_catalog_hashes_five_hundred_notes_and_reuses_parses() {
    let temp = tempfile::tempdir().unwrap();
    let store = NoteStore::new(&temp.path().join("notes"), &temp.path().join("recovery")).unwrap();
    let lane = store.personal_lane().unwrap();
    for index in 0..500 {
        let mut note = super::tests_format::fixture();
        note.scope = NoteScope::Personal;
        note.id = format!("mem_{index:08x}-d086-4870-abc6-725251e8a263");
        fs::write(lane.path().join(note.filename()), render(&note).unwrap()).unwrap();
    }
    assert_eq!(store.catalog(&lane).unwrap().entries.len(), 500);
    let start = Instant::now();
    let catalog = store.catalog(&lane).unwrap();
    println!(
        "warm 500-note complete digest catalog: {:?}",
        start.elapsed()
    );
    assert!(catalog.complete);
    assert_eq!(catalog.entries.len(), 500);
}

#[test]
fn snapshot_reads_pin_original_digest_and_refuse_entries_outside_the_lane() {
    let temp = tempfile::tempdir().unwrap();
    let store = NoteStore::new(&temp.path().join("notes"), &temp.path().join("recovery")).unwrap();
    let lane = store.personal_lane().unwrap();
    let mut note = super::tests_format::fixture();
    note.scope = NoteScope::Personal;
    let path = lane.path().join(note.filename());
    fs::write(&path, render(&note).unwrap()).unwrap();
    let catalog = store.catalog(&lane).unwrap();
    let reads = store
        .snapshot_catalog_entries(&lane, &catalog.entries)
        .unwrap();
    assert_eq!(
        reads[0].read_ref.content_hash,
        catalog.entries[0].content_hash
    );
    note.body = "Human edited the same revision".into();
    fs::write(&path, render(&note).unwrap()).unwrap();
    assert!(reads[0].read_ref.read_token.is_empty());
    assert!(store
        .read_snapshot(&lane, &path, &note.id, &reads[0].read_ref, note.status)
        .is_err());
    let mut forged = catalog.entries;
    forged[0].path = temp.path().join("outside.md");
    assert!(store.snapshot_catalog_entries(&lane, &forged).is_err());
}
