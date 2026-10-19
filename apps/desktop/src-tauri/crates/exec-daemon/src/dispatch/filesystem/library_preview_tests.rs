use super::*;

fn generated(fixture: &Seeded) -> (std::path::PathBuf, std::path::PathBuf, String) {
    let base = fixture._guard.path().canonicalize().unwrap();
    let root = base.join("exec/worktrees/repo/thread");
    fs::create_dir_all(&root).unwrap();
    fixture
        .daemon
        .services
        .store
        .lock_connection()
        .unwrap()
        .execute_batch(&format!(
            "UPDATE threads SET worktree_path='{}' WHERE id='thread-1';",
            root.display()
        ))
        .unwrap();
    let draft = exec_domain::paths::drafts_path_for_worktree(&root).unwrap();
    let canvas = draft.join("canvases/demo");
    let hash = "a".repeat(40);
    fs::create_dir_all(canvas.join("media/aa")).unwrap();
    let file = canvas.join(format!("media/aa/{hash}.png"));
    fs::write(&file, b"image").unwrap();
    fs::write(
        canvas.join("canvas.json"),
        serde_json::to_vec(&serde_json::json!({
            "id":"cp_abc", "media":[{"hash":hash,"ext":"png","source":"generated"}]
        }))
        .unwrap(),
    )
    .unwrap();
    (root, file, format!("draft:cp_abc:{hash}"))
}

fn preview(
    fixture: &Seeded,
    user: &str,
    path: &std::path::Path,
    id: &str,
) -> Result<serde_json::Value, String> {
    call(
        fixture,
        user,
        "authorize_document_path",
        serde_json::json!({
            "path": path,
            "generation": {"repository_id":"repo-1", "thread_id":"thread-1", "generation_id":id}
        }),
    )
}

#[test]
fn generated_preview_grants_only_the_exact_manifest_file() {
    let fixture = seeded();
    let (_, file, id) = generated(&fixture);
    let grant = preview(&fixture, "user-1", &file, &id).unwrap();
    assert_eq!(grant["path"], file.to_string_lossy().as_ref());
    assert_eq!(grant["roots"], serde_json::json!([file]));
    assert_eq!(grant["exact_path"], true);
    assert!(call(
        &fixture,
        "user-1",
        "authorize_document_path",
        serde_json::json!({"path":file})
    )
    .is_err());
}

#[test]
fn generated_preview_refuses_foreign_unknown_and_non_manifest_files() {
    let fixture = seeded();
    let (root, file, id) = generated(&fixture);
    assert!(preview(&fixture, "user-2", &file, &id).is_err());
    assert!(preview(&fixture, "user-1", &file, "unknown").is_err());
    assert!(call(
        &fixture,
        "user-1",
        "authorize_document_path",
        serde_json::json!({
            "path": file,
            "generation": {"repository_id":"unknown", "thread_id":"thread-1", "generation_id":id}
        })
    )
    .is_err());
    let unrelated = root.join("private.png");
    fs::write(&unrelated, b"private").unwrap();
    assert!(preview(&fixture, "user-1", &unrelated, &id).is_err());
    let private = file.parent().unwrap().join("private.png");
    fs::write(&private, b"private").unwrap();
    assert!(preview(&fixture, "user-1", &private, &id).is_err());
    assert!(preview(
        &fixture,
        "user-1",
        &file
            .parent()
            .unwrap()
            .parent()
            .unwrap()
            .parent()
            .unwrap()
            .join("canvas.json"),
        &id
    )
    .is_err());
}

#[cfg(unix)]
#[test]
fn generated_preview_refuses_a_symlink_replacing_the_generated_file() {
    let fixture = seeded();
    let (root, file, id) = generated(&fixture);
    let secret = root.join("secret.png");
    fs::write(&secret, b"secret").unwrap();
    fs::remove_file(&file).unwrap();
    std::os::unix::fs::symlink(secret, &file).unwrap();
    assert!(preview(&fixture, "user-1", &file, &id).is_err());
}
