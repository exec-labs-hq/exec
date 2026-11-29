//! Unit tests for custom MCP Loop grant enforcement, `computer_*` opt-in & `:0` refusal, and Studio roundtrip.

use std::fs;
use std::time::{Duration, Instant};

use exec_domain::store::loops::mcp_grants::{LoopMcpTransport, UpsertLoopMcpGrant};
use exec_mcp_hub::{Principal, Provider, ToolCall};
use exec_mcp_protocol::tool::ErrorCode;
use rusqlite::params;
use serde_json::json;

use super::computer::ComputerManager;
use super::tests::{conv_call, seed_two_users_and_projects};
use crate::boot::boot_test_fixture;

#[test]
fn custom_mcp_loop_grants_refuse_ungranted_or_revoked_servers_and_never_inherit_owner_mcp() {
    let root = tempfile::tempdir().unwrap();
    let (wt1, wt2) = (root.path().join("wt1"), root.path().join("wt2"));
    fs::create_dir_all(&wt1).unwrap();
    fs::create_dir_all(&wt2).unwrap();
    let daemon = boot_test_fixture(root.path()).unwrap();
    seed_two_users_and_projects(&daemon, &wt1, &wt2);
    {
        let conn = daemon.services.store.lock_connection().unwrap();
        conn.execute(
            "INSERT INTO loops(id,user_id,repository_id,slug,name,goal,created_at_ms,updated_at_ms)
             VALUES('loop-1','user-1','repo-1','nightly','Nightly','Ship',1,1)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO threads(id,repository_id,loop_id,user_id,kind,title,branch,worktree_path,last_active,pinned,created_at,updated_at,state)
             VALUES('loop-thread-1','repo-1','loop-1','user-1','repository','Loop T','main',?1,1,0,1,1,'active')",
            params![wt1.to_str().unwrap()],
        )
        .unwrap();
        conn.execute_batch(
            "INSERT INTO user_mcp_conversations(conversation_id,user_id) VALUES('conv-1','user-1');",
        )
        .unwrap();
    }

    let gate = &daemon.services.remote_tools.custom_mcp;
    let ungranted = gate
        .authorize_loop_server("user-1", "loop-thread-1", None, None, "linear", "read")
        .unwrap_err();
    assert_eq!(ungranted.code, ErrorCode::NotAllowed);

    daemon
        .services
        .store
        .upsert_loop_mcp_grant(&UpsertLoopMcpGrant {
            id: None,
            user_id: "user-1",
            loop_id: "loop-1",
            server_id: "linear",
            transport: LoopMcpTransport::Http,
            endpoint_or_command: "https://mcp.linear.app/sse",
            args: &[],
            allowed_effects: &["read".to_owned()],
            secret_ref: None,
            expected_version: None,
            now_ms: 10,
        })
        .unwrap();
    assert!(gate
        .authorize_loop_server("user-1", "loop-thread-1", None, None, "linear", "read")
        .is_ok());
    assert!(gate
        .authorize_loop_server("user-1", "loop-thread-1", None, None, "linear", "write")
        .is_err());

    daemon
        .services
        .store
        .revoke_loop_mcp_grant("user-1", "loop-1", "linear", Some(1), 20)
        .unwrap();
    assert!(gate
        .authorize_loop_server("user-1", "loop-thread-1", None, None, "linear", "read")
        .is_err());
}

#[test]
fn computer_refuses_without_opt_in_and_rejects_physical_display_zero() {
    for bad in [":0", ":0.0", ":1", ":200"] {
        assert!(ComputerManager::validate_private_display(bad).is_err());
    }
    assert_eq!(
        ComputerManager::validate_private_display(":99").unwrap(),
        99
    );
    assert_eq!(
        ComputerManager::validate_private_display(":142").unwrap(),
        142
    );

    let root = tempfile::tempdir().unwrap();
    let comp = ComputerManager::new(root.path());
    let err = comp
        .call(ToolCall {
            call_id: "c1".into(),
            session: "s1".into(),
            tool: "computer_open".into(),
            principal: Principal::LocalUser,
            arguments: json!({ "app": "xterm" }),
            deadline: Instant::now() + Duration::from_secs(5),
        })
        .unwrap_err();
    assert_eq!(err.code, ErrorCode::NotAllowed);

    assert!(comp
        .handle_action(
            "user-1",
            None,
            "computer_set_opt_in",
            &json!({ "enabled": true })
        )
        .is_err());
    let state = comp
        .handle_action(
            "user-1",
            None,
            "computer_set_opt_in",
            &json!({ "enabled": true, "consent": true }),
        )
        .unwrap();
    assert_eq!(state["optInEnabled"], true);
}

#[test]
fn headless_provider_registration_validates_full_tool_catalog_and_studio_roundtrip() {
    let root = tempfile::tempdir().unwrap();
    let (wt1, wt2) = (root.path().join("wt1"), root.path().join("wt2"));
    fs::create_dir_all(&wt1).unwrap();
    fs::create_dir_all(&wt2).unwrap();
    let daemon = boot_test_fixture(root.path()).unwrap();
    seed_two_users_and_projects(&daemon, &wt1, &wt2);

    let isolated_hub = exec_mcp_hub::Hub::new();
    daemon
        .services
        .remote_tools
        .register_headless_providers(isolated_hub.registry())
        .unwrap();
    for id in [
        "remote_browser",
        "remote_artifacts",
        "remote_studio",
        "remote_computer",
    ] {
        assert!(isolated_hub.registry().has_provider(id));
    }

    let created = daemon
        .services
        .remote_tools
        .studio
        .call(conv_call(
            "user-1",
            "thread-1",
            "conv-1",
            "canvas_open",
            json!({ "create": { "title": "Hero Mock" } }),
        ))
        .unwrap();
    let cid = created.value["canvas"].as_str().unwrap().to_owned();
    let shot = daemon
        .services
        .remote_tools
        .studio
        .call(conv_call(
            "user-1",
            "thread-1",
            "conv-1",
            "canvas_screenshot",
            json!({ "canvas": cid }),
        ))
        .unwrap();
    assert!(shot.image.is_some());
}
