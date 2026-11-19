//! Real authenticated dispatch against a disposable repository.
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

fn git(root: &Path, args: &[&str]) {
    assert!(Command::new("git")
        .arg("-C")
        .arg(root)
        .args(args)
        .status()
        .unwrap()
        .success());
}
fn context(user: &str) -> RequestContext {
    RequestContext {
        principal: VerifiedPrincipal {
            user_id: user.into(),
            organization_id: None,
            organization_role: None,
        },
        subscriber_id: "source-control-test".into(),
        control: None,
    }
}

#[test]
fn source_control_roundtrip_and_foreign_scope_are_enforced() {
    let temp = tempfile::tempdir().unwrap();
    let data = temp.path().canonicalize().unwrap();
    native_account::initialize(&data, "source-control-owner");
    let root = data.join("repository");
    std::fs::create_dir(&root).unwrap();
    git(&root, &["init", "--quiet", "--initial-branch=main"]);
    git(&root, &["config", "user.name", "Source Control Test"]);
    git(&root, &["config", "user.email", "test@example.invalid"]);
    std::fs::write(root.join("literal[1].txt"), "new content\n").unwrap();
    let daemon = boot(&data).unwrap();
    daemon
        .services
        .store
        .upsert_user(&PublicUser {
            id: "source-control-owner".into(),
            email: "test@example.invalid".into(),
            email_verified: true,
            display_name: "Test".into(),
            given_name: "Test".into(),
            family_name: String::new(),
            avatar_url: String::new(),
        })
        .unwrap();
    daemon
        .services
        .store
        .insert_repository(
            "source-control-owner",
            &Repository {
                id: "source-control-repo".into(),
                name: "Test".into(),
                path: root.to_string_lossy().into_owned(),
                base_branch: "main".into(),
                origin: "local".into(),
                remote_url: None,
                color: None,
                avatar_url: None,
                created_at: 1,
                updated_at: 1,
            },
        )
        .unwrap();
    let owner = context("source-control-owner");
    let invoke = |name: &str, args: Value| dispatch_unary(&daemon.services, &owner, name, args);
    let snapshot = invoke("git_workspace_snapshot", json!({"worktree_path":root})).unwrap();
    assert_eq!(snapshot["branch"], "main");
    assert!(snapshot["head"].is_null());
    assert_eq!(snapshot["files"][0]["path"], "literal[1].txt");
    invoke(
        "git_workspace_action",
        json!({"worktree_path":root,"action":{
            "kind":"stage","paths":["literal[1].txt"],"expectedRevision":snapshot["revision"]
        }}),
    )
    .unwrap();
    let staged = invoke("git_workspace_snapshot", json!({"worktree_path":root})).unwrap();
    assert_eq!(staged["files"][0]["indexStatus"], "A");
    let patch = invoke(
        "git_workspace_diff",
        json!({"worktree_path":root,"path":"literal[1].txt","staged":true}),
    )
    .unwrap();
    assert!(patch.as_str().unwrap().contains("+new content"));
    invoke(
        "git_workspace_action",
        json!({"worktree_path":root,"action":{
            "kind":"commit","message":"Add fixture","expectedRevision":staged["revision"]
        }}),
    )
    .unwrap();
    let committed = invoke("git_workspace_snapshot", json!({"worktree_path":root})).unwrap();
    assert!(committed["files"].as_array().unwrap().is_empty());
    let foreign = context("foreign-account");
    for (name, extra) in [
        ("git_workspace_snapshot", json!({})),
        (
            "git_workspace_diff",
            json!({"path":"literal[1].txt","staged":false}),
        ),
        ("git_workspace_action", json!({"action":{"kind":"fetch"}})),
        (
            "git_workspace_history",
            json!({"request":{"skip":0,"limit":20,"allRefs":false}}),
        ),
        ("git_workspace_compare", json!({"request":{"base":"main"}})),
        (
            "git_workspace_commit_diff",
            json!({"request":{"oid":"a".repeat(40)}}),
        ),
        ("git_pr_snapshot", json!({"number":1})),
        ("git_pr_list", json!({"request":{"cursor":null}})),
        (
            "git_pr_page",
            json!({"request":{"number":1,"collection":"comments","cursor":"cursor"}}),
        ),
        (
            "git_pr_action",
            json!({"action":{"kind":"comment","number":1,"body":"Hello"}}),
        ),
        (
            "git_pr_advanced_action",
            json!({"action":{"kind":"draft","number":1}}),
        ),
        (
            "git_pr_check_log",
            json!({"request":{"number":1,"runId":1}}),
        ),
        (
            "git_pr_file_patch",
            json!({"request":{"number":1,"path":"file.txt","headOid":"a".repeat(40)}}),
        ),
    ] {
        let mut args = extra;
        args["worktree_path"] = json!(root);
        if name.starts_with("git_pr_") && name != "git_pr_snapshot" {
            args["repository_key"] = json!("fixture-key");
        }
        let error = dispatch_unary(&daemon.services, &foreign, name, args).unwrap_err();
        assert_eq!(
            error.code, "permission_denied",
            "{name} must authorize before Git or GitHub work"
        );
    }
}
