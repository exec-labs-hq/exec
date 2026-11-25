//! A personal chat's unsaved canvases live beside its managed folder, never inside it.
use super::*;
use std::fs;

const ID: &str = "cp_cccc-3333";

fn personal() -> (PathBuf, Grant) {
    let root = std::env::temp_dir().join(format!("studio-personal-{}", uuid::Uuid::new_v4()));
    fs::create_dir(&root).unwrap();
    let root = root.canonicalize().unwrap();
    let scope = root.join("work_scopes/thread");
    fs::create_dir_all(&scope).unwrap();
    let grant = Grant {
        read_only: false,
        thread_id: "thread".into(),
        actor: "person:test".into(),
        local_epoch: 1,
        account_epoch: 1,
        worktree: scope.clone(),
        roots: vec![scope.to_string_lossy().into_owned()],
    };
    (root, grant)
}

fn manifest(folder: &Path) {
    let manifest = serde_json::json!({
        "schema": 1, "id": ID, "title": "Landing", "createdAt": "2026-10-11T00:00:00Z",
        "engine": "exec-studio@1", "root": "root",
        "pages": [{"id": "page", "name": "Page 1", "file": "pages/001-page-1.jsonl"}], "media": [],
    });
    fs::write(folder.join("canvas.json"), manifest.to_string()).unwrap();
}

#[test]
fn a_personal_draft_is_created_published_and_discarded_in_the_native_owned_drafts_folder() {
    let (root, grant) = personal();
    let (folder, slug) = create_folder(&grant, Root::Drafts, "Landing").unwrap();
    manifest(&folder);
    assert!(folder.starts_with(root.join("work_drafts/thread/canvases")));
    assert!(
        !grant.worktree.join("canvases").exists(),
        "nothing inside the chat folder"
    );
    assert_eq!(publish_draft(&grant, &slug, ID).unwrap(), "landing");
    assert!(grant
        .worktree
        .join("canvases/landing/canvas.json")
        .is_file());
    assert!(!root.join("work_drafts/thread/canvases/landing").exists());
    let (folder, slug) = create_folder(&grant, Root::Drafts, "Second").unwrap();
    manifest(&folder);
    discard_draft(&grant, &slug, ID).unwrap();
    assert!(!folder.exists());
    let _ = fs::remove_dir_all(root);
}

#[test]
fn a_personal_video_uses_editor_storage_with_the_same_managed_scope_grant() {
    let (root, grant) = personal();
    let (folder, slug) = create_folder(&grant, Root::EditorDrafts, "Landing").unwrap();
    manifest(&folder);
    assert!(folder.starts_with(root.join("work_drafts/thread/editor")));
    assert!(!grant.worktree.join("canvases").exists());
    assert_eq!(
        publish_draft_at(&grant, &slug, ID).unwrap(),
        (Root::EditorSaved, "landing".into())
    );
    assert!(grant.worktree.join("editor/landing/canvas.json").is_file());
    assert!(!grant.worktree.join("canvases").exists());
    assert!(!folder.exists());
    let _ = fs::remove_dir_all(root);
}

#[test]
fn a_folder_that_is_not_a_managed_scope_still_has_no_drafts_root() {
    let (root, mut grant) = personal();
    let stray = root.join("elsewhere/thread");
    fs::create_dir_all(&stray).unwrap();
    grant.worktree = stray.clone();
    grant.roots = vec![stray.to_string_lossy().into_owned()];
    assert!(create_folder(&grant, Root::Drafts, "Landing").is_err());
    let _ = fs::remove_dir_all(root);
}

#[test]
fn a_view_only_grant_keeps_the_hosts_working_folders_out_of_the_archived_folder() {
    let (root, mut grant) = personal();
    grant.read_only = true;
    let wiring = wiring(&grant, Root::Saved, "landing").unwrap();
    std::fs::write(wiring.join("stale-cache"), "x").unwrap();
    let blobs = blobs(&grant).unwrap();
    assert!(wiring.starts_with(root.join("work_drafts/thread/.readonly/wiring")));
    assert!(blobs.starts_with(root.join("work_drafts/thread/.readonly")));
    assert_eq!(
        fs::read_dir(&grant.worktree).unwrap().count(),
        0,
        "nothing written in the chat folder"
    );
    let again = super::wiring(&grant, Root::Saved, "landing").unwrap();
    assert!(
        again.join("stale-cache").exists(),
        "a second viewer cannot delete a live host's wiring"
    );
    assert_ne!(
        again,
        super::wiring(&grant, Root::Drafts, "landing").unwrap(),
        "saved and draft hosts have separate wiring"
    );
    let _ = fs::remove_dir_all(root);
}
