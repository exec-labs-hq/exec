//! End-to-end tool contracts use checked files and the host's own checkout.
mod support;
use exec_mcp_hub::Provider;
use serde_json::{json, Value};
use std::fs;
use support::memory_fixture::{make_call, MemoryTestFixture};

fn call(f: &MemoryTestFixture, session: &str, tool: &str, args: Value) -> Value {
    f.provider
        .call(make_call(session, tool, args))
        .unwrap()
        .value
}
fn read(f: &MemoryTestFixture, session: &str, id: &str) -> Value {
    let page = call(
        f,
        session,
        "memory_retrieve",
        json!({"id":id,"detail":"full"}),
    );
    page["items"][0].clone()
}
fn checked_args(note: &Value, action: &str) -> Value {
    json!({"scope":"project","title":"Changed rule","lines":["Updated reusable workflow."],
        "decision":{"action":action,"target_id":note["id"]},"read_token":note["read_token"],
        "expected_revision":note["revision"],"expected_content_hash":note["content_hash"]})
}

#[tokio::test(flavor = "multi_thread")]
async fn retrieve_checks_scope_and_status_even_for_exact_ids_and_paths() {
    let f = MemoryTestFixture::setup().await;
    let note = read(&f, "session_a", &f.proj_a_id);
    assert_eq!(note["id"], f.proj_a_id);
    assert!(note["read_token"].is_string());
    assert!(note["content_hash"].as_str().unwrap().len() == 64);
    assert_eq!(
        call(
            &f,
            "session_a",
            "memory_retrieve",
            json!({"id":f.proj_b_id})
        )["total"],
        0
    );
    let other = read(&f, "session_b", &f.proj_b_id);
    let denied = f.provider.call(make_call(
        "session_a",
        "memory_retrieve",
        json!({"path":other["path"]}),
    ));
    assert!(denied.is_err() || denied.unwrap().value["total"] == 0);
    let archived = call(
        &f,
        "session_a",
        "memory_remember",
        checked_args(&note, "archive"),
    );
    assert_eq!(archived["outcome"], "archived");
    assert_eq!(
        call(
            &f,
            "session_a",
            "memory_retrieve",
            json!({"id":f.proj_a_id})
        )["total"],
        0
    );
    let archived_note = call(
        &f,
        "session_a",
        "memory_retrieve",
        json!({"id":f.proj_a_id,"status":"archived","detail":"full"}),
    )["items"][0]
        .clone();
    assert_eq!(archived_note["id"], f.proj_a_id);

    assert_eq!(
        call(
            &f,
            "session_a",
            "memory_remember",
            checked_args(&archived_note, "restore")
        )["outcome"],
        "restored"
    );
    f.shutdown_signal.trigger();
}

#[tokio::test(flavor = "multi_thread")]
async fn unchanged_revision_hand_edits_conflict_and_keep_authoritative_content() {
    let f = MemoryTestFixture::setup().await;
    let note = read(&f, "session_a", &f.proj_a_id);
    let path = note["path"].as_str().unwrap();
    let before = fs::read_to_string(path).unwrap();
    let edited = before.replace(
        "Confidential database schema for Project A",
        "Human edited this rule without changing its revision.",
    );
    assert_ne!(edited, before);
    fs::write(path, &edited).unwrap();
    let conflict = call(
        &f,
        "session_a",
        "memory_remember",
        checked_args(&note, "replace"),
    );
    assert_eq!(conflict["outcome"], "conflict");
    assert_eq!(fs::read_to_string(path).unwrap(), edited);
    let fresh = read(&f, "session_a", &f.proj_a_id);
    assert_eq!(fresh["revision"], note["revision"]);
    assert_ne!(fresh["content_hash"], note["content_hash"]);
    f.shutdown_signal.trigger();
}

#[tokio::test(flavor = "multi_thread")]
async fn target_write_without_checked_metadata_needs_a_decision() {
    let f = MemoryTestFixture::setup().await;
    let note = read(&f, "session_a", &f.proj_a_id);
    let mut args = checked_args(&note, "append");
    for key in ["read_token", "expected_revision", "expected_content_hash"] {
        args.as_object_mut().unwrap().remove(key);
    }
    assert_eq!(
        call(&f, "session_a", "memory_remember", args)["outcome"],
        "needs_decision"
    );
    let invalid = f.provider.call(make_call(
        "session_a",
        "memory_retrieve",
        json!({"project_id":f.project_b,"id":f.proj_b_id}),
    ));
    assert!(invalid.is_err());
    f.shutdown_signal.trigger();
}

#[tokio::test(flavor = "multi_thread")]
async fn skip_and_dry_run_do_not_consume_session_capacity_or_write_files() {
    use exec_memory_protocol::{MemoryOp, SettingsPatch};
    let f = MemoryTestFixture::setup().await;
    f.manager
        .query(MemoryOp::UpdateMemorySettings {
            patch: SettingsPatch {
                agent_session_write_cap: Some(1),
                ..Default::default()
            },
        })
        .await
        .unwrap();
    let count = fs::read_dir(std::path::Path::new(&f.root_a).join(".exec/memory"))
        .unwrap()
        .count();
    assert_eq!(
        call(
            &f,
            "session_a",
            "memory_remember",
            json!({"scope":"project","decision":{"action":"skip"}})
        )["outcome"],
        "skipped"
    );
    let args = json!({"scope":"project","title":"Another independent rule","lines":["Use a separate reusable routine."],"decision":{"action":"new"},"dry_run":true});
    call(&f, "session_a", "memory_remember", args);
    assert_eq!(
        fs::read_dir(std::path::Path::new(&f.root_a).join(".exec/memory"))
            .unwrap()
            .count(),
        count
    );
    let saved = call(
        &f,
        "session_a",
        "memory_remember",
        json!({"scope":"project","title":"Another independent rule","lines":["Use a separate reusable routine."],"decision":{"action":"new"}}),
    );
    assert_eq!(saved["outcome"], "saved");
    f.shutdown_signal.trigger();
}

#[tokio::test(flavor = "multi_thread")]
async fn unknown_project_retrieval_does_not_fall_back_to_personal_notes() {
    let f = MemoryTestFixture::setup().await;
    let error = f
        .provider
        .call(make_call(
            "session_unbound",
            "memory_retrieve",
            json!({"query":"confidential", "project":"missing-project"}),
        ))
        .unwrap_err();
    assert_eq!(error.code, exec_mcp_protocol::tool::ErrorCode::NotFound);
    assert_eq!(error.message, "Memory project not found");
    f.shutdown_signal.trigger();
}

#[tokio::test(flavor = "multi_thread")]
async fn restarting_a_session_without_a_checkout_clears_its_old_project_binding() {
    let f = MemoryTestFixture::setup().await;
    f.provider.session_started("session_a", None, None, None);
    let result = call(
        &f,
        "session_a",
        "memory_remember",
        json!({"scope":"project", "title":"Restarted session rule", "lines":["Use the current checkout only."]}),
    );
    assert_eq!(result["refused_reason"], "no_project");
    let result = call(
        &f,
        "session_a",
        "memory_retrieve",
        json!({"id":f.proj_a_id}),
    );
    assert_eq!(result["total"], 0);
    f.shutdown_signal.trigger();
}
