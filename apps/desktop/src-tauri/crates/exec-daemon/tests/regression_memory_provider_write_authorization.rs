//! Checked MCP mutations cannot use another checkout's valid read reference.
mod support;
use exec_mcp_hub::Provider;
use serde_json::json;
use std::fs;
use support::memory_fixture::{make_call, MemoryTestFixture};

#[tokio::test(flavor = "multi_thread")]
async fn remember_cannot_mutate_another_projects_note_with_its_valid_read_token() {
    let fixture = MemoryTestFixture::setup().await;
    let page = fixture
        .provider
        .call(make_call(
            "session_b",
            "memory_retrieve",
            json!({"id":fixture.proj_b_id,"detail":"full"}),
        ))
        .unwrap()
        .value;
    let note = &page["items"][0];
    assert_eq!(note["id"], fixture.proj_b_id);
    let path = note["path"].as_str().unwrap();
    let before = fs::read(path).unwrap();
    for action in ["replace", "archive"] {
        let error = fixture
            .provider
            .call(make_call(
                "session_a",
                "memory_remember",
                json!({"scope":"project","title":"Unauthorized replacement",
                "lines":["This must never replace another project's lesson."],
                "decision":{"action":action,"target_id":note["id"]},
                "read_token":note["read_token"],"expected_revision":note["revision"],
                "expected_content_hash":note["content_hash"]}),
            ))
            .unwrap_err();
        assert!(
            error.message.contains("outside the bound project"),
            "{action}: {}",
            error.message
        );
        assert_eq!(
            fs::read(path).unwrap(),
            before,
            "{action} changed the other checkout"
        );
    }
    fixture.shutdown_signal.trigger();
}

#[tokio::test(flavor = "multi_thread")]
async fn unbound_project_write_cannot_use_another_sessions_valid_read_token() {
    let fixture = MemoryTestFixture::setup().await;
    let page = fixture
        .provider
        .call(make_call(
            "session_b",
            "memory_retrieve",
            json!({"id":fixture.proj_b_id,"detail":"full"}),
        ))
        .unwrap()
        .value;
    let note = &page["items"][0];
    let path = note["path"].as_str().unwrap();
    let before = fs::read(path).unwrap();
    let result = fixture
        .provider
        .call(make_call(
            "session_unbound",
            "memory_remember",
            json!({"scope":"project","decision":{"action":"archive","target_id":note["id"]},
            "read_token":note["read_token"],"expected_revision":note["revision"],
            "expected_content_hash":note["content_hash"]}),
        ))
        .unwrap()
        .value;
    assert_eq!(result["refused_reason"], "no_project");
    assert_eq!(fs::read(path).unwrap(), before);
    fixture.shutdown_signal.trigger();
}
