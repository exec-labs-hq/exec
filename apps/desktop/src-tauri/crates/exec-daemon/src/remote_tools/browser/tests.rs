//! Regression tests for Browser egress ranges, live localhost grants, and lease-owned cleanup.

use std::fs;

use exec_mcp_hub::{Provider, ToolCall};
use exec_mcp_protocol::tool::ErrorCode;
use serde_json::json;

use super::egress::validate_browser_url;
use crate::boot::{boot_test_fixture, Daemon};
use crate::remote_tools::tests::{conv_call, seed_two_users_and_projects};
use crate::remote_tools::CallerScope;

fn fixture() -> (tempfile::TempDir, Daemon) {
    let root = tempfile::tempdir().unwrap();
    let (wt1, wt2) = (root.path().join("wt1"), root.path().join("wt2"));
    fs::create_dir_all(&wt1).unwrap();
    fs::create_dir_all(&wt2).unwrap();
    let daemon = boot_test_fixture(root.path()).unwrap();
    seed_two_users_and_projects(&daemon, &wt1, &wt2);
    let conn = daemon.services.store.lock_connection().unwrap();
    conn.execute_batch(
        "INSERT INTO conversations(id,thread_id,user_id,title,harness_id,title_source,created_at,updated_at)
         VALUES ('conv-1c','thread-1','user-1','Chat 1C','codex','generated',1,1);",
    )
    .unwrap();
    drop(conn);
    (root, daemon)
}

fn tabs_call(conversation: &str, session: &str) -> ToolCall {
    let mut call = conv_call(
        "user-1",
        "thread-1",
        conversation,
        "browser_tabs",
        json!({}),
    );
    call.session = session.to_owned();
    call
}

fn scope(daemon: &Daemon, conversation: &str) -> CallerScope {
    let call = tabs_call(conversation, "scope-probe");
    CallerScope::from_principal(&daemon.services.store, &call.principal).unwrap()
}

#[test]
fn private_internal_and_mapped_ranges_are_refused_by_default() {
    for blocked in [
        "http://10.1.2.3/",
        "http://172.16.0.9/",
        "http://172.31.255.254/",
        "http://192.168.1.20/",
        "http://100.64.0.1/",
        "http://100.127.255.254/",
        "http://198.18.0.1/",
        "http://198.19.255.254/",
        "http://[fc00::1]/",
        "http://[fdff::1]/",
        "http://[::10.0.0.1]/",
        "http://[::ffff:192.168.0.1]/",
        "http://[::ffff:93.184.216.34]/",
        "http://[fe80::1]/",
        "http://100.100.100.200/",
    ] {
        assert!(
            validate_browser_url(blocked, &[]).is_err(),
            "must block {blocked}"
        );
    }
    for allowed in [
        "https://93.184.216.34/docs",
        "http://100.63.255.255/",
        "http://172.32.0.1/",
        "http://198.20.0.1/",
    ] {
        assert!(
            validate_browser_url(allowed, &[]).is_ok(),
            "must allow {allowed}"
        );
    }
    assert!(validate_browser_url("http://127.0.0.1:5173/", &[5173]).is_ok());
    assert!(validate_browser_url("http://[::1]:5173/", &[5173]).is_ok());
}

#[test]
fn unresolvable_hostnames_fail_closed() {
    assert!(validate_browser_url("http://no-such-host.invalid/", &[]).is_err());
}

#[test]
fn last_lease_release_removes_session_artifacts_and_earlier_release_keeps_them() {
    let (_root, daemon) = fixture();
    let browser = &daemon.services.remote_tools.browser;
    let shots = browser.storage_root.join("conv-1");
    browser.call(tabs_call("conv-1", "lease-a")).unwrap();
    browser.call(tabs_call("conv-1", "lease-b")).unwrap();
    fs::create_dir_all(&shots).unwrap();
    fs::write(shots.join("tab-1.png"), b"png").unwrap();

    browser.session_ended("unrelated-session");
    browser.session_ended("lease-a");
    assert!(shots.exists(), "lease-b still owns it");
    browser.session_ended("lease-b");
    assert!(!shots.exists(), "last lease cleans up");
}

#[test]
fn project_grants_are_live_for_every_conversation_and_revoke_is_immediate() {
    let (_root, daemon) = fixture();
    let browser = &daemon.services.remote_tools.browser;
    let (owner, sibling) = (scope(&daemon, "conv-1"), scope(&daemon, "conv-1c"));
    let granted =
        |s: &CallerScope| browser.state_for_scope(s, None, false)["allowedLocalhostPorts"].clone();

    let project = CallerScope {
        conversation_id: None,
        ..owner.clone()
    };
    browser.allow_localhost_port(&project, 5173, true).unwrap();
    browser.allow_localhost_port(&owner, 4321, true).unwrap();
    assert_eq!(granted(&owner), json!([4321, 5173]));
    assert_eq!(granted(&sibling), json!([5173]));
    browser.call(tabs_call("conv-1c", "lease-c")).unwrap();

    browser.allow_localhost_port(&project, 5173, false).unwrap();
    assert_eq!(granted(&sibling), json!([]));
    let denied = browser
        .call(conv_call(
            "user-1",
            "thread-1",
            "conv-1c",
            "browser_open",
            json!({ "url": "http://localhost:5173/" }),
        ))
        .unwrap_err();
    assert_eq!(denied.code, ErrorCode::NotAllowed);
}
