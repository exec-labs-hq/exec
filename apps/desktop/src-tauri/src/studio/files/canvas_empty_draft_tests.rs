use super::*;
use serde_json::json;

struct TestRoot(std::path::PathBuf);

impl Drop for TestRoot {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

#[test]
fn empty_canvas_close_detects_an_agent_edit_or_unsettled_recovery() {
    let temp =
        TestRoot(std::env::temp_dir().join(format!("canvas-draft-{}", uuid::Uuid::new_v4())));
    std::fs::create_dir_all(&temp.0).unwrap();
    let owner = temp.0.canonicalize().unwrap();
    let worktree = owner.join("work_scopes/bot");
    std::fs::create_dir_all(&worktree).unwrap();
    let grant = Grant {
        thread_id: "bot".into(),
        actor: "person:test".into(),
        local_epoch: 1,
        account_epoch: 1,
        worktree: worktree.clone(),
        roots: vec![worktree.to_string_lossy().into_owned()],
        read_only: false,
    };
    let (folder, slug) = create_folder(&grant, Root::Drafts, "Flow").unwrap();
    std::fs::create_dir(folder.join("pages")).unwrap();
    std::fs::write(
        folder.join("canvas.json"),
        json!({
            "schema":1,"id":"cp_123","title":"Flow",
            "createdAt":"2026-01-01T00:00:00Z","engine":"exec-studio@1","root":"root",
            "pages":[{"id":"page","name":"Page 1","file":"pages/001-page.jsonl"}],
            "media":[]
        })
        .to_string(),
    )
    .unwrap();
    let page = folder.join("pages/001-page.jsonl");
    let header = "{\"t\":\"page\",\"id\":\"page\"}\n";
    std::fs::write(&page, header).unwrap();
    require_empty_canvas(&grant, &slug, "cp_123").unwrap();
    std::fs::write(&page, format!("{header}{{\"t\":\"node\"}}\n")).unwrap();
    assert_eq!(
        require_empty_canvas(&grant, &slug, "cp_123")
            .unwrap_err()
            .code,
        "conflict"
    );
    std::fs::write(
        &page,
        r#"{"t":"page","id":"page","pluginData":{"execDrawingPageBackground":"{\"r\":0.2,\"g\":0.2,\"b\":0.2,\"a\":1}"}}"#,
    )
    .unwrap();
    assert_eq!(
        require_empty_canvas(&grant, &slug, "cp_123")
            .unwrap_err()
            .code,
        "conflict"
    );
    std::fs::write(page, header).unwrap();

    let wiring = wiring(&grant, Root::Drafts, &slug).unwrap();
    std::fs::create_dir_all(wiring.join("local")).unwrap();
    std::fs::write(wiring.join("local/ydoc.bin"), b"unsettled").unwrap();
    assert_eq!(
        require_empty_canvas(&grant, &slug, "cp_123")
            .unwrap_err()
            .code,
        "conflict"
    );
    assert!(folder.is_dir());
}
