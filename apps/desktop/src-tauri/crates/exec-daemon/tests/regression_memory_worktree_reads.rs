//! Checked Console saves preserve their original checkout despite union changes.
mod support;
use exec_mcp_hub::Provider;
use serde_json::json;
use std::fs;
use support::memory_fixture::{make_call, MemoryTestFixture};
fn read(f: &MemoryTestFixture, session: &str, id: &str) -> serde_json::Value {
    f.provider
        .call(make_call(
            session,
            "memory_retrieve",
            json!({"id": id, "detail":"full"}),
        ))
        .unwrap()
        .value["items"][0]
        .clone()
}

#[tokio::test(flavor = "multi_thread")]
async fn agents_read_their_checkout_and_ui_saves_the_original_union_read() {
    use exec_memory_protocol::{MemoryOp, MemoryResult, MemoryScopeKind, RawDraft};
    let f = MemoryTestFixture::setup().await;
    let original = read(&f, "session_a", &f.proj_a_id);
    let clone = std::path::Path::new(&f.root_a)
        .parent()
        .unwrap()
        .join("another checkout");
    fs::create_dir_all(clone.join(".git")).unwrap();
    fs::copy(
        std::path::Path::new(&f.root_a).join(".git/config"),
        clone.join(".git/config"),
    )
    .unwrap();
    fs::create_dir_all(clone.join(".exec/memory")).unwrap();
    let clone_path = clone.join(".exec/memory").join(
        std::path::Path::new(original["path"].as_str().unwrap())
            .file_name()
            .unwrap(),
    );
    let clone_body = fs::read_to_string(original["path"].as_str().unwrap())
        .unwrap()
        .replace("revision: 1", "revision: 2")
        .replace(
            "Confidential database schema for Project A",
            "Another checkout's changed content.",
        );
    fs::write(&clone_path, &clone_body).unwrap();
    let project = f.project_a.clone();
    let clone_root = clone.to_string_lossy().into_owned();
    let registered = clone_root.clone();
    f.db.with_write(move |conn| {
        exec_memoryd::projects::register_project_root(conn, &project, &registered)
    })
    .await
    .unwrap();
    f.provider.session_started(
        "session_clone",
        Some(&f.project_a),
        Some(&clone_root),
        Some("codex"),
    );
    let own = read(&f, "session_a", &f.proj_a_id);
    let other = read(&f, "session_clone", &f.proj_a_id);
    assert_eq!(own["path"], original["path"]);
    assert_ne!(own["content_hash"], other["content_hash"]);
    let displayed = f
        .manager
        .query(MemoryOp::GetMemory {
            memory_id: f.proj_a_id.clone(),
            project_id: Some(f.project_a.clone()),
            checkout: None,
        })
        .await
        .unwrap();
    let MemoryResult::GetMemory(displayed) = displayed else {
        panic!("expected detail")
    };
    assert_eq!(
        displayed.memory.path.as_deref(),
        Some(clone_path.to_str().unwrap())
    );
    // Move the union winner after the Console read. Its checked save still names the earlier clone.
    let original_path = own["path"].as_str().unwrap();
    let advanced = fs::read_to_string(original_path)
        .unwrap()
        .replace("revision: 1", "revision: 4");
    fs::write(original_path, &advanced).unwrap();
    let result = f
        .manager
        .query(MemoryOp::UpdateMemory {
            memory_id: f.proj_a_id.clone(),
            read_ref: displayed.memory.read_ref,
            operation_id: Some("ui-original-union-read".into()),
            draft: RawDraft {
                title: "Console checked save".into(),
                lines: vec!["Write only the checkout that was displayed.".into()],
                labels: vec![],
                applies_when: None,
                refs: vec![],
                scope_kind: MemoryScopeKind::Project,
                scope_id: Some(f.project_a.clone()),
            },
        })
        .await
        .unwrap();
    let MemoryResult::UpdateMemory(saved) = result else {
        panic!("expected saved record")
    };
    assert_eq!(saved.path.as_deref(), Some(clone_path.to_str().unwrap()));
    assert_eq!(fs::read_to_string(original_path).unwrap(), advanced);
    assert!(fs::read_to_string(clone_path)
        .unwrap()
        .contains("Write only the checkout that was displayed."));
    f.shutdown_signal.trigger();
}
