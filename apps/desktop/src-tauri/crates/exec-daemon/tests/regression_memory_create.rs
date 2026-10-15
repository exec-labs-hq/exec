//! Regression tests for `memory_create` authorization, idempotence, and validation.
#[path = "support/native_account.rs"]
mod native_account;

use exec_daemon::{
    boot::boot,
    dispatch::{dispatch_unary, RequestContext},
};
use exec_domain::{
    store::{PublicUser, Repository},
    VerifiedPrincipal,
};
use serde_json::{json, Value};
use std::{path::Path, process::Command};

fn git_init(dir: &Path) {
    assert!(Command::new("git")
        .args(["init", "--quiet"])
        .arg(dir)
        .status()
        .unwrap()
        .success());
}

fn create_req(op_id: &str, title: &str, body: &str, kind: &str, scope_id: Option<&str>) -> Value {
    json!({
        "operation_id": op_id,
        "title": title,
        "body": body,
        "scope_kind": kind,
        "scope_id": scope_id,
    })
}

#[test]
fn memory_create_enforces_ownership_idempotence_and_validation() {
    let temp = tempfile::tempdir().unwrap();
    let data = temp.path().canonicalize().unwrap();
    native_account::initialize(&data, "scope-owner");

    let checkout = temp.path().join("unobserved-project");
    git_init(&checkout);
    let checkout = checkout.canonicalize().unwrap();
    let path = checkout.to_str().unwrap();
    let canonical = exec_memoryd::resolve_memory_scope(path).unwrap();

    let daemon = boot(&data).unwrap();
    daemon
        .services
        .store
        .upsert_user(&PublicUser {
            id: "scope-owner".into(),
            email: "owner@example.com".into(),
            email_verified: true,
            display_name: "Owner".into(),
            given_name: "Owner".into(),
            family_name: String::new(),
            avatar_url: String::new(),
        })
        .unwrap();
    let repository = Repository {
        id: "repo-unobserved-uuid".into(),
        name: "Unobserved Project".into(),
        path: path.into(),
        base_branch: "main".into(),
        origin: "local".into(),
        remote_url: None,
        color: None,
        avatar_url: None,
        created_at: 1,
        updated_at: 1,
    };
    daemon
        .services
        .store
        .insert_repository("scope-owner", &repository)
        .unwrap();

    let context = RequestContext {
        principal: VerifiedPrincipal {
            user_id: "scope-owner".into(),
            organization_id: None,
            organization_role: None,
        },
        subscriber_id: "create-test".into(),
        delegated_actor: None,
        control: None,
    };
    let invoke = |name: &str, args: Value| dispatch_unary(&daemon.services, &context, name, args);

    // 1. Unobserved workspace repository ("never-run workspace") succeeds on first create.
    let create_payload = json!({
        "operation_id": "op-create-unobserved-1",
        "title": "Run cargo check first",
        "body": "Always run cargo check before opening a pull request.",
        "labels": ["rust", "workflow"],
        "applies_when": "When editing Rust crates",
        "refs": ["Cargo.toml"],
        "scope_kind": "project",
        "scope_id": repository.id,
    });
    let created = invoke("memory_create", create_payload.clone()).unwrap();
    assert_eq!(created["title"], "Run cargo check first");
    assert_eq!(created["scope_id"], canonical);
    assert_eq!(created["labels"], json!(["rust", "workflow"]));
    assert_eq!(created["applies_when"], "When editing Rust crates");
    assert_eq!(created["refs"], json!(["Cargo.toml"]));
    assert!(Path::new(created["path"].as_str().unwrap()).exists());

    let listed = invoke("memory_list", json!({ "project_id": canonical })).unwrap();
    assert_eq!(listed["memories"].as_array().unwrap().len(), 1);
    assert_eq!(listed["memories"][0]["id"], created["id"]);

    let projects = invoke("memory_project_list", json!({})).unwrap();
    assert!(projects
        .as_array()
        .unwrap()
        .iter()
        .any(|p| p["project_id"] == canonical));

    // 2. Foreign principal ("other-owner") rejected for path, repository.id, AND opaque canonical scope_id.
    let other = RequestContext {
        principal: VerifiedPrincipal {
            user_id: "other-owner".into(),
            ..context.principal.clone()
        },
        ..context.clone()
    };
    for target in [path, repository.id.as_str(), canonical.as_str()] {
        let req = create_req(
            &format!("op-foreign-{target}"),
            "Foreign",
            "Denied.",
            "project",
            Some(target),
        );
        let err = dispatch_unary(&daemon.services, &other, "memory_create", req).unwrap_err();
        assert_eq!(err.code, "unauthorized", "rejected target {target}");
    }

    // 3. Unregistered git directory passed as scope_id -> rejected with unauthorized.
    let unregistered = temp.path().join("unregistered-repo");
    git_init(&unregistered);
    let unreg = create_req(
        "op-unreg-1",
        "Unregistered",
        "Denied.",
        "project",
        unregistered.to_str(),
    );
    assert_eq!(
        invoke("memory_create", unreg).unwrap_err().code,
        "unauthorized"
    );

    // 4. Delegated actor calling memory_create -> rejected with unauthorized.
    let env = daemon
        .services
        .delegations
        .issue_root(
            context.principal.clone(),
            "thread-1".into(),
            "conv-1".into(),
        )
        .unwrap();
    let actor = daemon
        .services
        .delegations
        .authenticate(&env.capability, daemon.services.now_ms())
        .unwrap();
    let delegated_ctx = RequestContext {
        delegated_actor: Some(actor),
        ..context.clone()
    };
    let del_req = create_req(
        "op-del-1",
        "Agent direct create",
        "Denied.",
        "user_global",
        None,
    );
    let del_err =
        dispatch_unary(&daemon.services, &delegated_ctx, "memory_create", del_req).unwrap_err();
    assert_eq!(del_err.code, "unauthorized");

    // 5. Idempotent replay: same operation_id + same payload returns same MemoryRecord;
    //    same operation_id + different payload returns conflict.
    let replayed = invoke("memory_create", create_payload).unwrap();
    assert_eq!(replayed["id"], created["id"]);
    let listed_after_replay = invoke("memory_list", json!({ "project_id": canonical })).unwrap();
    assert_eq!(listed_after_replay["memories"].as_array().unwrap().len(), 1);

    let conflict_req = create_req(
        "op-create-unobserved-1",
        "Different title with reused operation_id",
        "Different body content.",
        "project",
        Some(&repository.id),
    );
    assert_eq!(
        invoke("memory_create", conflict_req).unwrap_err().code,
        "conflict"
    );

    // 6. Duplicate content with a new operation_id -> invalid_request.
    let dup_req = create_req(
        "op-create-duplicate-1",
        "Run cargo check first",
        "Always run cargo check before opening a pull request.",
        "project",
        Some(&canonical),
    );
    let dup_err = invoke("memory_create", dup_req).unwrap_err();
    assert_eq!(dup_err.code, "invalid_request");
    assert!(dup_err
        .message
        .contains("A memory already has the same content"));

    // 7. Validation failures: empty title, > 4 labels, unclosed code fence -> invalid_request.
    for (op_id, title, body, labels) in [
        ("op-val-empty-title", "   ", "Valid body.", vec!["a"]),
        (
            "op-val-labels",
            "Valid title",
            "Valid body.",
            vec!["l1", "l2", "l3", "l4", "l5"],
        ),
        (
            "op-val-fence",
            "Unclosed fence",
            "```rust\nfn main() {}",
            vec!["rust"],
        ),
    ] {
        let mut req = create_req(op_id, title, body, "user_global", None);
        req["labels"] = json!(labels);
        assert_eq!(
            invoke("memory_create", req).unwrap_err().code,
            "invalid_request",
            "case {op_id}"
        );
    }

    // 8. user_global create succeeds and appears in memory_list.
    let personal = invoke(
        "memory_create",
        create_req(
            "op-personal-1",
            "Prefer concise commit messages",
            "Use imperative mood in the subject line.",
            "user_global",
            None,
        ),
    )
    .unwrap();
    assert_eq!(personal["scope_kind"], "user_global");
    assert!(personal["scope_id"].is_null());
    let all_memories = invoke("memory_list", json!({ "project_id": null })).unwrap();
    assert!(all_memories["memories"]
        .as_array()
        .unwrap()
        .iter()
        .any(|row| row["id"] == personal["id"]));

    // 9. Unknown field rejection -> invalid_request.
    let mut unknown = create_req("op-unk-1", "Unknown", "Body.", "user_global", None);
    unknown["unexpected"] = json!(true);
    assert_eq!(
        invoke("memory_create", unknown).unwrap_err().code,
        "invalid_request"
    );
}
