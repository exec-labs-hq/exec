//! File Save proof and opaque Document admission at the daemon boundary.
use super::personal_resources::{call, personal};
use super::{context, studio::native};
use serde_json::{json, Value};

#[test]
fn personal_markdown_creation_returns_an_editable_resource_without_overwriting() {
    let fixture = native();
    let (thread, folder) = personal(&fixture);
    std::fs::write(folder.join("Untitled.md"), "keep me").unwrap();
    let user = context("user-1");
    let opened = call(
        &fixture,
        &user,
        "personal_resource_create_markdown",
        json!({"thread_id":thread}),
    )
    .unwrap();
    assert_eq!(opened["threadId"], thread);
    assert_eq!(opened["access"], "edit");
    assert_eq!(opened["kind"], "document");
    assert_eq!(opened["title"], "Untitled 2.md");
    assert_eq!(opened["admission"]["content"], "");
    assert_eq!(opened["admission"]["readOnly"], false);
    assert!(!opened.to_string().contains(folder.to_str().unwrap()));

    let reopened = call(
        &fixture,
        &user,
        "personal_resource_open",
        json!({"thread_id":thread,"resource_id":opened["resourceId"]}),
    )
    .unwrap();
    assert_eq!(opened, reopened);
    let stored = call(&fixture, &user, "personal_resource_save", json!({
        "thread_id":thread,"resource_id":opened["resourceId"],"content":"# Notes\n",
        "expected_modified_at":opened["admission"]["modifiedAt"],"expected_sha256":opened["admission"]["sha256"]
    })).unwrap();
    assert_eq!(stored["resourceId"], opened["resourceId"]);
    assert_eq!(
        std::fs::read_to_string(folder.join("Untitled.md")).unwrap(),
        "keep me"
    );
    assert_eq!(
        std::fs::read_to_string(folder.join("Untitled 2.md")).unwrap(),
        "# Notes\n"
    );
}

#[test]
fn personal_markdown_creation_refuses_other_callers_archives_and_supplied_paths() {
    let fixture = native();
    let (thread, folder) = personal(&fixture);
    let user = context("user-1");
    let other = context("user-2");
    let mut remote = context("user-1");
    remote.subscriber_id = "remote".into();
    let create = |ctx, payload| call(&fixture, ctx, "personal_resource_create_markdown", payload);
    assert_eq!(
        create(&remote, json!({"thread_id":thread})),
        Err("signed_out".into())
    );
    assert_eq!(
        create(&other, json!({"thread_id":thread})),
        Err("signed_out".into())
    );
    assert_eq!(
        create(&user, json!({"thread_id":"thread-1"})),
        Err("not_found".into())
    );
    assert_eq!(
        create(&user, json!({"thread_id":thread,"path":folder})),
        Err("invalid_request".into())
    );
    fixture
        .daemon
        .services
        .store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE conversations SET archived_at=9 WHERE thread_id=?1",
            [&thread],
        )
        .unwrap();
    assert_eq!(
        create(&user, json!({"thread_id":thread})),
        Err("read_only".into())
    );
    assert!(!folder.join("Untitled.md").exists());
}

#[test]
fn personal_markdown_creation_keeps_its_id_openable_at_the_inventory_limit() {
    let fixture = native();
    let (thread, folder) = personal(&fixture);
    for number in 0..exec_domain::fs::TASK_FILES_MAX {
        std::fs::write(folder.join(format!("Report-{number}.txt")), "existing").unwrap();
    }
    let user = context("user-1");
    let opened = call(
        &fixture,
        &user,
        "personal_resource_create_markdown",
        json!({"thread_id":thread}),
    )
    .unwrap();
    assert_eq!(
        call(
            &fixture,
            &user,
            "personal_resource_open",
            json!({"thread_id":thread,"resource_id":opened["resourceId"]})
        )
        .unwrap(),
        opened
    );
}

#[test]
fn a_file_without_a_claim_cannot_be_saved_through_the_daemon() {
    let fixture = native();
    let (thread, folder) = personal(&fixture);
    std::fs::write(folder.join("notes.md"), "old").unwrap();
    let saved = call(
        &fixture,
        &context("user-1"),
        "personal_resource_save",
        json!({"thread_id": thread, "resource_id": "file_00000000000000000000000000000000", "content": "new", "expected_modified_at": 0, "expected_sha256": "0"}),
    );
    assert_eq!(saved, Err("not_found".into()));
    assert_eq!(
        std::fs::read_to_string(folder.join("notes.md")).unwrap(),
        "old"
    );
}

#[test]
fn the_document_grant_refuses_paths_mixed_identities_and_unclaimed_files() {
    let fixture = native();
    let (thread, folder) = personal(&fixture);
    std::fs::write(folder.join("notes.md"), "old").unwrap();
    let user = context("user-1");
    let grant = |payload: Value| call(&fixture, &user, "authorize_document_path", payload);
    let identity =
        json!({"thread_id": thread, "resource_id": "file_00000000000000000000000000000000"});
    assert_eq!(
        grant(json!({"personal": identity})),
        Err("io_failed".into())
    );
    assert_eq!(
        grant(json!({"path": folder.join("notes.md"), "personal": identity})),
        Err("io_failed".into()),
        "a renderer path never accompanies an identity"
    );
    assert_eq!(
        grant(
            json!({"personal": identity, "generation": {"repository_id": "repo-1", "thread_id": null, "generation_id": "x"}})
        ),
        Err("io_failed".into())
    );
    // The folder is not a registered root, so a plain path grant still refuses it.
    assert_eq!(
        grant(json!({"path": folder.join("notes.md")})),
        Err("io_failed".into())
    );
}

#[test]
fn a_save_without_the_sha_proof_is_an_invalid_request() {
    let fixture = native();
    let (thread, folder) = personal(&fixture);
    std::fs::write(folder.join("notes.md"), "old").unwrap();
    let saved = call(
        &fixture,
        &context("user-1"),
        "personal_resource_save",
        json!({"thread_id": thread, "resource_id": "file_00000000000000000000000000000000", "content": "new", "expected_modified_at": 0}),
    );
    assert_eq!(saved, Err("invalid_request".into()));
    assert_eq!(
        std::fs::read_to_string(folder.join("notes.md")).unwrap(),
        "old"
    );
}

#[path = "agent_instructions_tests.rs"]
mod agent_instructions;
