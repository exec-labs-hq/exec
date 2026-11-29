//! Live SSH E2E tests for remote creative MCP state/actions, Loop custom MCP grants,
//! opt-in Linux computer-use consent/takeover/teardown, and runner revocation fencing.

mod ssh_live_e2e_support;

use std::process::Command;

use serde_json::{json, Value};
use ssh_live_e2e_support::{
    connect_real_ssh_daemon, ensure_worktree_thread, wait_register_repo, LiveSshEndpoint,
};

#[test]
fn ubuntu_vm_remote_tools_computer_consent_mcp_grants_and_scope_refusal() {
    let Ok(vm_json) = std::env::var("EXEC_LIMA_LIVE_JSON") else {
        return;
    };
    let vm: Value = serde_json::from_str(&vm_json).unwrap();
    let ep = LiveSshEndpoint {
        host: vm["host"].as_str().unwrap().into(),
        port: vm["port"].as_u64().unwrap() as u16,
        user: vm["user"].as_str().unwrap().into(),
        key_path: vm["keyPath"].as_str().unwrap().into(),
        known_hosts: "/tmp/exec-lima-known-hosts".into(),
    };

    let (client, _) = connect_real_ssh_daemon(&ep, "u-vm", "tools001").unwrap();
    let summary = client
        .call(
            "remote_tool_state",
            json!({ "kind": "summary" }),
            "rts-sum",
            10_000,
        )
        .unwrap();
    assert_eq!(summary["sandboxAvailable"], true);
    assert_eq!(summary["browserReady"], true);
    assert_eq!(summary["mediaReady"], true);
    assert_eq!(summary["studioReady"], true);
    assert_eq!(summary["computerUseOptIn"], false);

    let home_browse = client
        .call("browse_host_dir", json!({}), "br-t0", 10_000)
        .unwrap();
    let exec_home = home_browse["homePath"].as_str().unwrap();
    let slug = format!("ssh-tools-e2e-{}", chrono::Utc::now().timestamp_millis());
    ssh_live_e2e_support::sandbox_fixture::init_vm_git_repo(&slug);
    let repo_path = format!("{exec_home}/projects/{slug}");
    let repo_id = wait_register_repo(&client, &repo_path, "reg-t1");
    let (thread_id, _wt_path) = ensure_worktree_thread(&client, &repo_id);

    // Cross-thread / unauthorized scope access must fail closed.
    let bad_scope = client.call(
        "remote_tool_state",
        json!({ "kind": "all", "thread_id": "foreign-thread-does-not-exist" }),
        "rts-bad",
        10_000,
    );
    assert!(bad_scope.is_err(), "foreign thread scope must be refused");

    // Scoped Browser + Artifacts + Studio + Computer state for owned remote thread.
    let scoped = client
        .call(
            "remote_tool_state",
            json!({ "kind": "all", "thread_id": thread_id }),
            "rts-ok",
            10_000,
        )
        .unwrap();
    assert!(scoped["browser"].is_object());
    assert!(scoped["studio"].is_object());
    assert!(scoped["computer"].is_object());

    // Opt-in Linux computer use: consent gate, takeover, resume, and disable teardown.
    let no_consent = client.call(
        "remote_tool_action",
        json!({ "action": "computer_set_opt_in", "enabled": true, "consent": false, "thread_id": thread_id }),
        "cmp-nc",
        10_000,
    );
    assert!(
        no_consent.is_err(),
        "computer use without explicit consent must fail"
    );

    let opted_in = client
        .call(
            "remote_tool_action",
            json!({ "action": "computer_set_opt_in", "enabled": true, "consent": true, "thread_id": thread_id }),
            "cmp-on",
            10_000,
        )
        .unwrap();
    assert_eq!(opted_in["optInEnabled"], true);

    let taken = client
        .call(
            "remote_tool_action",
            json!({ "action": "computer_takeover", "thread_id": thread_id }),
            "cmp-tk",
            10_000,
        )
        .unwrap();
    assert_eq!(taken["takenOver"], true);

    let resumed = client
        .call(
            "remote_tool_action",
            json!({ "action": "computer_resume", "thread_id": thread_id }),
            "cmp-rs",
            10_000,
        )
        .unwrap();
    assert_eq!(resumed["takenOver"], false);

    let disabled = client
        .call(
            "remote_tool_action",
            json!({ "action": "computer_set_opt_in", "enabled": false, "thread_id": thread_id }),
            "cmp-off",
            10_000,
        )
        .unwrap();
    assert_eq!(disabled["optInEnabled"], false);
    assert_eq!(disabled["active"], false);

    // Owner-scoped Loop custom HTTPS MCP grant upsert, list, and revoke.
    let saved_loop = client
        .call(
            "loop_save",
            json!({
                "action": "create",
                "repository_id": repo_id,
                "name": "Custom MCP Grant Loop",
                "goal": "Verify revocable custom HTTPS MCP grant",
                "schedule": null,
                "time_limit_seconds": 600,
                "settings": { "harnessId": "codex", "isolationMode": "sandbox_per_run" }
            }),
            "lp-mcp",
            10_000,
        )
        .unwrap();
    let loop_id = saved_loop["id"]
        .as_str()
        .or_else(|| saved_loop["loopId"].as_str())
        .unwrap();
    let grant = client
        .call(
            "loop_mcp_grant_upsert",
            json!({
                "loopId": loop_id,
                "serverId": "linear-https",
                "transport": "http",
                "endpointOrCommand": "https://mcp.linear.app/sse",
                "allowedEffects": ["read"]
            }),
            "g-up",
            10_000,
        )
        .unwrap();
    assert_eq!(grant["serverId"], "linear-https");

    let grants = client
        .call(
            "loop_mcp_grant_list",
            json!({ "loopId": loop_id }),
            "g-ls",
            10_000,
        )
        .unwrap();
    assert_eq!(grants.as_array().unwrap().len(), 1);

    let revoked = client
        .call(
            "loop_mcp_grant_revoke",
            json!({ "loopId": loop_id, "serverId": "linear-https" }),
            "g-rv",
            10_000,
        )
        .unwrap();
    assert!(revoked["revokedAtMs"].is_number() || revoked["revoked"].as_bool() == Some(true));
}

#[test]
fn revoked_runner_enrollment_fences_ssh_stdio_immediately() {
    let Ok(summary_path) = std::env::var("EXEC_SSH_FIXTURE_SUMMARY") else {
        return;
    };
    let summary: Value =
        serde_json::from_str(&std::fs::read_to_string(summary_path).unwrap()).unwrap();
    let ep_b = LiveSshEndpoint {
        host: summary["hostB"]["host"].as_str().unwrap().into(),
        port: summary["hostB"]["port"].as_u64().unwrap() as u16,
        user: summary["hostB"]["user"].as_str().unwrap().into(),
        key_path: summary["hostB"]["keyPath"].as_str().unwrap().into(),
        known_hosts: summary["hostB"]["knownHosts"].as_str().unwrap().into(),
    };

    assert!(Command::new("docker")
        .args([
            "exec",
            "-u",
            "execuser",
            "exec-sshd-b",
            "bash",
            "-ceu",
            "mkdir -p ~/.local/share/exec/data/runner && chmod 0700 ~/.local/share/exec/data/runner && printf '{\"enrollmentId\":\"enr-rev-1\",\"hostId\":\"ssh_rev\",\"userId\":\"u-e2e\",\"pubGeneration\":1,\"apiBaseUrl\":\"https://api.exec.test\",\"leaseToken\":\"tok\",\"leaseExpiresAtMs\":1,\"revoked\":true}' > ~/.local/share/exec/data/runner/enrollment.json && chmod 0600 ~/.local/share/exec/data/runner/enrollment.json"
        ])
        .status()
        .unwrap()
        .success());

    let res = connect_real_ssh_daemon(&ep_b, "u-e2e", "rev0001");
    let _ = Command::new("docker")
        .args([
            "exec",
            "-u",
            "execuser",
            "exec-sshd-b",
            "rm",
            "-f",
            "/home/execuser/.local/share/exec/data/runner/enrollment.json",
        ])
        .status();
    let _ = Command::new("docker")
        .args([
            "exec",
            "-u",
            "execuser",
            "exec-sshd-b",
            "/home/execuser/.local/share/exec/runner/current/bin/execd",
            "ssh-stdio",
            "--nonce",
            "restore01",
            "--bind-owner",
            "u-e2e",
        ])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .status();
    assert!(
        res.is_err(),
        "revoked runner enrollment must refuse ssh-stdio connection"
    );
}
