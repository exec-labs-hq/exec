use super::*;

fn legacy_video(fixture: &Fixture, slug: &str, id: &str) -> PathBuf {
    let folder = fixture.worktree.join("canvases").join(slug);
    fs::create_dir_all(&folder).unwrap();
    let manifest = serde_json::json!({
        "schema": 1, "id": id, "title": "Saved video", "createdAt": "2026-10-11T00:00:00Z",
        "engine": "exec-studio@1", "root": "root",
        "pages": [{"id": "page", "name": "Page 1", "file": "pages/001-page-1.jsonl"}],
        "media": [],
        "timeline": {"tracks": [], "clips": []},
    });
    fs::write(folder.join("canvas.json"), manifest.to_string()).unwrap();
    folder
}

#[test]
fn editor_draft_publish_and_discard_do_not_store_content_or_wiring_under_canvas() {
    let fixture = Fixture::new();
    let canvas = fixture.draft("Shared title", OTHER);
    let (draft, slug) = create_folder(&fixture.grant, Root::EditorDrafts, "Shared title").unwrap();
    Fixture::manifest(&draft, ID, "Shared title");
    fs::write(draft.join("motion.html"), b"editable sources").unwrap();
    let audio_hash = "a".repeat(40);
    fs::create_dir_all(draft.join("media/aa")).unwrap();
    fs::write(
        draft.join(format!("media/aa/{audio_hash}.mp3")),
        b"generated-audio-bytes",
    )
    .unwrap();
    let old_wiring = wiring(&fixture.grant, Root::EditorDrafts, &slug).unwrap();
    fs::write(old_wiring.join("history"), b"paid generations").unwrap();
    assert!(draft.starts_with(fixture.root.join("exec/drafts/repo-1/thread/editor")));
    assert!(old_wiring.starts_with(fixture.root.join("exec/drafts/repo-1/thread/.exec/editor")));

    // A draft containing media blobs in `media/` is never mistaken for an empty discardable draft.
    assert!(require_empty_canvas(&fixture.grant, &slug, ID).is_err());

    let (saved_root, saved_slug) = publish_draft_at(&fixture.grant, &slug, ID).unwrap();
    assert_eq!(saved_root, Root::EditorSaved);
    assert_eq!(dir_label(saved_root, &saved_slug), "editor/shared-title");
    let saved = fixture.worktree.join("editor/shared-title");
    assert_eq!(
        fs::read(saved.join("motion.html")).unwrap(),
        b"editable sources"
    );
    assert_eq!(
        fs::read(saved.join(format!("media/aa/{audio_hash}.mp3"))).unwrap(),
        b"generated-audio-bytes"
    );
    assert_eq!(
        fs::read(fixture.worktree.join(".exec/editor/shared-title/history")).unwrap(),
        b"paid generations"
    );
    assert!(!draft.exists());
    assert!(!old_wiring.exists());
    assert!(!fixture.worktree.join("canvases").exists());
    assert!(project(&fixture.grant, Root::Drafts, &canvas).is_ok());

    let (discarded, discard_slug) =
        create_folder(&fixture.grant, Root::EditorDrafts, "Discard").unwrap();
    Fixture::manifest(&discarded, "cp_d1ca2d", "Discard");
    discard_draft(&fixture.grant, &discard_slug, "cp_d1ca2d").unwrap();
    assert!(!discarded.exists());
    assert!(saved.exists());
}

#[test]
fn design_canvas_is_never_mistaken_for_a_legacy_editor_or_migrated() {
    let fixture = Fixture::new();
    fixture.saved("design-only", ID);
    let design_dir = fixture.worktree.join("canvases/design-only");
    let design_wiring = wiring(&fixture.grant, Root::Saved, "design-only").unwrap();
    fs::write(design_wiring.join("history"), b"canvas history").unwrap();

    assert_eq!(
        editor_project(&fixture.grant, Root::EditorSaved, "design-only", ID)
            .unwrap_err()
            .code,
        project_missing().code
    );
    assert_eq!(
        migrate_editor(&fixture.grant, Root::EditorSaved, "design-only", ID)
            .unwrap_err()
            .code,
        project_missing().code
    );
    assert!(design_dir.join("canvas.json").is_file());
    assert!(design_wiring.join("history").is_file());
    assert!(!fixture.worktree.join("editor").exists());
}

#[test]
fn reopening_a_legacy_video_moves_all_content_and_wiring_and_is_idempotent() {
    let fixture = Fixture::new();
    let source = legacy_video(&fixture, "agent-platform", ID);
    fs::write(source.join("motion.html"), b"editable sources").unwrap();
    let old_wiring = wiring(&fixture.grant, Root::Saved, "agent-platform").unwrap();
    fs::write(old_wiring.join("history"), b"paid generations").unwrap();
    fixture.saved("other", OTHER);

    assert!(migrate_editor(&fixture.grant, Root::EditorSaved, "agent-platform", OTHER).is_err());
    assert!(!fixture.worktree.join("editor").exists());
    let editor = migrate_editor(&fixture.grant, Root::EditorSaved, "agent-platform", ID).unwrap();
    assert_eq!(editor, fixture.worktree.join("editor/agent-platform"));
    assert_eq!(
        fs::read(editor.join("motion.html")).unwrap(),
        b"editable sources"
    );
    assert_eq!(
        fs::read(fixture.worktree.join(".exec/editor/agent-platform/history")).unwrap(),
        b"paid generations"
    );
    assert!(!source.exists());
    assert!(!old_wiring.exists());
    assert!(project(&fixture.grant, Root::Saved, "other").is_ok());
    assert_eq!(
        migrate_editor(&fixture.grant, Root::EditorSaved, "agent-platform", ID).unwrap(),
        editor
    );
}

#[test]
fn a_collision_or_read_only_grant_preserves_the_legacy_video_and_other_project() {
    let fixture = Fixture::new();
    let source = legacy_video(&fixture, "agent-platform", ID);
    let old_wiring = wiring(&fixture.grant, Root::Saved, "agent-platform").unwrap();
    let mut read_only = fixture.grant.clone();
    read_only.read_only = true;
    assert_eq!(
        editor_project(&read_only, Root::EditorSaved, "agent-platform", ID).unwrap(),
        (Root::Saved, source.clone())
    );
    assert!(migrate_editor(&read_only, Root::EditorSaved, "agent-platform", ID).is_err());
    assert!(!fixture.worktree.join("editor").exists());

    let occupied = fixture.worktree.join("editor/agent-platform");
    fs::create_dir_all(&occupied).unwrap();
    Fixture::manifest(&occupied, OTHER, "Other video");
    assert_eq!(
        migrate_editor(&fixture.grant, Root::EditorSaved, "agent-platform", ID)
            .unwrap_err()
            .code,
        "conflict"
    );
    assert_eq!(manifest::read(&source).unwrap().id, ID);
    assert_eq!(manifest::read(&occupied).unwrap().id, OTHER);
    assert!(old_wiring.exists());
}
