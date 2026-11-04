use super::*;
use std::fs;

#[test]
fn wiring_regression_publication_retires_stale_wiring_without_deleting_its_files() {
    let root = std::env::temp_dir().join(format!("studio-wiring-{}", uuid::Uuid::new_v4()));
    let worktree = root.join("exec/worktrees/repository/thread");
    fs::create_dir_all(&worktree).unwrap();
    let worktree = worktree.canonicalize().unwrap();
    let root = root.canonicalize().unwrap();
    let grant = Grant {
        read_only: false,
        thread_id: "thread".into(),
        actor: "person:test".into(),
        local_epoch: 1,
        account_epoch: 1,
        worktree,
        roots: vec![root.to_string_lossy().into_owned()],
    };
    let (content, draft) = create_folder(&grant, Root::Drafts, "Copy").unwrap();
    fs::write(
        content.join("canvas.json"),
        serde_json::json!({
            "schema":1,"id":"cp_aaaa-1111","title":"Copy","createdAt":"2026-10-15T00:00:00Z",
            "engine":"exec-studio@1","root":"root",
            "pages":[{"id":"page","name":"Page 1","file":"pages/001-page-1.jsonl"}],"media":[]
        })
        .to_string(),
    )
    .unwrap();
    let incoming = wiring(&grant, Root::Drafts, &draft).unwrap();
    fs::write(incoming.join("generations.jsonl"), b"incoming history").unwrap();
    let prepared = saved_wiring_destination(&grant, "copy").unwrap();
    assert!(
        !prepared.exists(),
        "preparing a move must not create an empty wiring leaf"
    );
    let stale = wiring(&grant, Root::Saved, "copy").unwrap();
    fs::write(stale.join("preserve"), b"stale history").unwrap();
    publish_draft(&grant, &draft, "cp_aaaa-1111").unwrap();
    let parent = grant.worktree.join(".exec/design");
    let preserved = fs::read_dir(&parent)
        .unwrap()
        .filter_map(Result::ok)
        .any(|entry| {
            fs::read(entry.path().join("preserve")).is_ok_and(|bytes| bytes == b"stale history")
        });
    let history = fs::read(parent.join("copy/generations.jsonl")).unwrap();
    fs::remove_dir_all(root).unwrap();
    assert!(
        preserved,
        "publishing must never recursively delete stale wiring"
    );
    assert_eq!(history, b"incoming history");
}

#[cfg(unix)]
#[test]
fn wiring_regression_ancestor_swap_cannot_modify_external_wiring() {
    let root = std::env::temp_dir().join(format!("studio-wiring-swap-{}", uuid::Uuid::new_v4()));
    fs::create_dir_all(root.join(".exec/design/copy")).unwrap();
    fs::create_dir_all(root.join("incoming")).unwrap();
    fs::create_dir_all(root.join("outside/copy")).unwrap();
    let root = root.canonicalize().unwrap();
    fs::write(root.join("incoming/generations.jsonl"), b"incoming history").unwrap();
    fs::write(root.join("outside/copy/preserve"), b"external history").unwrap();
    let movement =
        wiring::WiringMove::capture(&root.join("incoming"), &root.join(".exec/design/copy"))
            .unwrap();
    fs::rename(root.join(".exec/design"), root.join("original-design")).unwrap();
    std::os::unix::fs::symlink(root.join("outside"), root.join(".exec/design")).unwrap();
    movement.publish().unwrap();
    assert_eq!(
        fs::read(root.join("outside/copy/preserve")).unwrap(),
        b"external history"
    );
    assert_eq!(
        fs::read(root.join("original-design/copy/generations.jsonl")).unwrap(),
        b"incoming history"
    );
    fs::remove_dir_all(root).unwrap();
}
