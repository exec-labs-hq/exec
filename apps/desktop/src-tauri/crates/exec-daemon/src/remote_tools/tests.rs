//! Unit tests for `remote_tools`: SSRF/metadata blocking and cross-project/cross-owner refusal.

use std::fs;
use std::time::{Duration, Instant};

use exec_domain::VerifiedPrincipal;
use exec_mcp_hub::{ConversationScope, OrchestrationAccess, Principal, Provider, ToolCall};
use exec_mcp_protocol::tool::ErrorCode;
use rusqlite::params;
use serde_json::json;

use super::browser_cdp::validate_browser_url;
use crate::boot::boot_test_fixture;
use crate::dispatch::{dispatch_unary, RequestContext};

pub(super) fn seed_two_users_and_projects(
    daemon: &crate::boot::Daemon,
    wt1: &std::path::Path,
    wt2: &std::path::Path,
) {
    let conn = daemon.services.store.lock_connection().unwrap();
    conn.execute_batch(
        "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES ('user-1','u1@example.com',1,1),('user-2','u2@example.com',1,1);",
    )
    .unwrap();
    conn.execute(
        "INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at) VALUES
            ('repo-1','user-1','Repo1','local',?1,'main',1,1),('repo-2','user-2','Repo2','local',?2,'main',1,1),('repo-1b','user-1','Repo1B','local',?2,'main',1,1)",
        params![wt1.to_str().unwrap(), wt2.to_str().unwrap()],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO threads(id,repository_id,user_id,kind,title,branch,worktree_path,last_active,pinned,created_at,updated_at,state) VALUES
            ('thread-1','repo-1','user-1','repository','T1','main',?1,1,0,1,1,'active'),
            ('thread-2','repo-2','user-2','repository','T2','main',?2,1,0,1,1,'active'),
            ('thread-1b','repo-1b','user-1','repository','T1B','main',?2,1,0,1,1,'active')",
        params![wt1.to_str().unwrap(), wt2.to_str().unwrap()],
    )
    .unwrap();
    conn.execute_batch(
        "INSERT INTO conversations(id,thread_id,user_id,title,harness_id,title_source,created_at,updated_at) VALUES
            ('conv-1','thread-1','user-1','Chat 1','codex','generated',1,1),
            ('conv-2','thread-2','user-2','Chat 2','codex','generated',1,1),
            ('conv-1b','thread-1b','user-1','Chat 1B','codex','generated',1,1);",
    )
    .unwrap();
}

pub(super) fn conv_call(
    user_id: &str,
    thread_id: &str,
    conv_id: &str,
    tool: &str,
    arguments: serde_json::Value,
) -> ToolCall {
    ToolCall {
        call_id: "call-1".into(),
        session: format!("sess-{conv_id}"),
        tool: tool.into(),
        principal: Principal::Conversation(ConversationScope {
            user_id: user_id.into(),
            thread_id: thread_id.into(),
            conversation_id: conv_id.into(),
            run_id: None,
            orchestration: OrchestrationAccess::None,
            capability_id: "cap-1".into(),
        }),
        arguments,
        deadline: Instant::now() + Duration::from_secs(10),
    }
}

fn req_ctx(user_id: &str) -> RequestContext {
    RequestContext {
        principal: VerifiedPrincipal {
            user_id: user_id.into(),
            organization_id: None,
            organization_role: None,
        },
        subscriber_id: "sub-1".into(),
        control: None,
    }
}

#[test]
fn browser_ssrf_and_metadata_guard_blocks_forbidden_schemes_metadata_and_unallowed_localhost() {
    for blocked in [
        "file:///etc/passwd",
        "chrome://settings",
        "javascript:alert(1)",
        "data:text/html,<h1>x</h1>",
        "http://169.254.169.254/latest/meta-data/",
        "http://[fd00:ec2::254]/latest/api/token",
        "http://[::ffff:169.254.169.254]/latest/",
        "http://0xa9fea9fe/latest/",
        "http://metadata.google.internal/computeMetadata/v1/",
        "http://127.0.0.1:8080/",
        "http://localhost:3000/",
    ] {
        assert!(
            validate_browser_url(blocked, &[]).is_err(),
            "must block {blocked}"
        );
    }
    assert!(validate_browser_url("http://localhost:5173/app", &[5173]).is_ok());
    assert!(validate_browser_url("http://127.0.0.1:5173/", &[5173]).is_ok());
    assert!(validate_browser_url("http://localhost:22/", &[22]).is_err());
    assert!(validate_browser_url("https://93.184.216.34/docs", &[]).is_ok());

    let root = tempfile::tempdir().unwrap();
    let (wt1, wt2) = (root.path().join("wt1"), root.path().join("wt2"));
    fs::create_dir_all(&wt1).unwrap();
    fs::create_dir_all(&wt2).unwrap();
    let daemon = boot_test_fixture(root.path()).unwrap();
    seed_two_users_and_projects(&daemon, &wt1, &wt2);

    let err = daemon
        .services
        .remote_tools
        .browser
        .call(conv_call(
            "user-1",
            "thread-1",
            "conv-1",
            "browser_open",
            json!({ "url": "http://169.254.169.254/latest" }),
        ))
        .unwrap_err();
    assert_eq!(err.code, ErrorCode::NotAllowed);
}

#[test]
fn artifacts_and_remote_tool_dispatch_refuse_cross_project_and_cross_owner_access() {
    let root = tempfile::tempdir().unwrap();
    let (wt1, wt2) = (root.path().join("wt1"), root.path().join("wt2"));
    fs::create_dir_all(&wt1).unwrap();
    fs::create_dir_all(&wt2).unwrap();
    let daemon = boot_test_fixture(root.path()).unwrap();
    seed_two_users_and_projects(&daemon, &wt1, &wt2);

    let opened = daemon
        .services
        .remote_tools
        .artifacts
        .call(conv_call(
            "user-1",
            "thread-1",
            "conv-1",
            "artifact_open",
            json!({ "create": { "title": "Secret Plan" } }),
        ))
        .unwrap();
    let art_id = opened.value["artifactId"].as_str().unwrap().to_owned();
    daemon
        .services
        .remote_tools
        .artifacts
        .call(conv_call(
            "user-1",
            "thread-1",
            "conv-1",
            "artifact_write",
            json!({ "artifact": art_id, "files": { "index.html": "<h1>Private</h1>" } }),
        ))
        .unwrap();

    let cross_user = daemon
        .services
        .remote_tools
        .artifacts
        .call(conv_call(
            "user-2",
            "thread-2",
            "conv-2",
            "artifact_read",
            json!({ "artifact": art_id }),
        ))
        .unwrap_err();
    assert_eq!(cross_user.code, ErrorCode::NotFound);

    let cross_project = daemon
        .services
        .remote_tools
        .artifacts
        .call(conv_call(
            "user-1",
            "thread-1b",
            "conv-1b",
            "artifact_read",
            json!({ "artifact": art_id }),
        ))
        .unwrap_err();
    assert_eq!(cross_project.code, ErrorCode::NotFound);

    let ok_state = dispatch_unary(
        &daemon.services,
        &req_ctx("user-1"),
        "remote_tool_state",
        json!({
            "kind": "artifacts",
            "conversation_id": "conv-1",
            "artifact_id": art_id,
            "include_files": true,
        }),
    )
    .unwrap();
    assert_eq!(
        ok_state["artifacts"]["selectedArtifact"]["contents"]["index.html"],
        "<h1>Private</h1>"
    );

    let denied_state = dispatch_unary(
        &daemon.services,
        &req_ctx("user-2"),
        "remote_tool_state",
        json!({
            "kind": "artifacts",
            "conversation_id": "conv-1",
            "artifact_id": art_id,
        }),
    )
    .unwrap_err();
    assert_eq!(denied_state.code, "not_allowed");
}

#[test]
fn oversized_existing_artifact_file_refuses_a_new_version() {
    let root = tempfile::tempdir().unwrap();
    let (first, second) = (root.path().join("wt1"), root.path().join("wt2"));
    fs::create_dir_all(&first).unwrap();
    fs::create_dir_all(&second).unwrap();
    let daemon = boot_test_fixture(root.path()).unwrap();
    seed_two_users_and_projects(&daemon, &first, &second);
    let manager = &daemon.services.remote_tools.artifacts;
    let call = |tool, args| conv_call("user-1", "thread-1", "conv-1", tool, args);
    let opened = manager
        .call(call(
            "artifact_open",
            json!({"create":{"title":"Document"}}),
        ))
        .unwrap();
    let id = opened.value["artifactId"].as_str().unwrap();
    manager
        .call(call(
            "artifact_write",
            json!({"artifact":id,"files":{"index.html":"initial"}}),
        ))
        .unwrap();
    let query = call("artifact_open", json!({"artifact":id}));
    let scope =
        super::CallerScope::from_principal(&daemon.services.store, &query.principal).unwrap();
    let (_, _, directory, _) = manager.locate(&scope, id).unwrap();
    let enlarged = std::fs::OpenOptions::new()
        .write(true)
        .open(directory.join("index.html"))
        .unwrap();
    enlarged.set_len(2 * 1024 * 1024 + 1).unwrap();

    let result = manager.call(call(
        "artifact_write",
        json!({"artifact":id,"files":{"notes.txt":"unchanged"}}),
    ));
    assert!(
        result.is_err(),
        "existing file must obey the same per-file limit as new content"
    );
    assert!(!directory.join("notes.txt").exists());
    assert_eq!(manager.locate(&scope, id).unwrap().3.current_version, 1);
}
