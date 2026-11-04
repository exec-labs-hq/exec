//! File Save proof and opaque Document admission at the daemon boundary.
use super::personal_resources::{call, personal};
use super::{context, studio::native};
use serde_json::{json, Value};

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
