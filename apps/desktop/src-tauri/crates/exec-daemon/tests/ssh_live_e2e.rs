//! Live end-to-end SSH integration tests over real `/usr/bin/ssh` -> `execd ssh-stdio`.

mod ssh_live_e2e_support;

use std::process::Command;
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use ssh_live_e2e_support::{
    connect_real_ssh_daemon, decode_pty_payload, ensure_worktree_thread, wait_register_repo,
    LiveSshEndpoint,
};

#[test]
fn two_endpoint_docker_sshd_isolates_conflicting_paths_and_refuses_wrong_host_key() {
    let Ok(summary_path) = std::env::var("EXEC_SSH_FIXTURE_SUMMARY") else {
        return;
    };
    let raw = std::fs::read_to_string(summary_path).expect("read summary.json");
    let summary: Value = serde_json::from_str(&raw).expect("parse summary.json");
    let mk = |k: &str| LiveSshEndpoint {
        host: summary[k]["host"].as_str().unwrap().into(),
        port: summary[k]["port"].as_u64().unwrap() as u16,
        user: summary[k]["user"].as_str().unwrap().into(),
        key_path: summary[k]["keyPath"].as_str().unwrap().into(),
        known_hosts: summary[k]["knownHosts"].as_str().unwrap().into(),
    };
    let (ep_a, ep_b) = (mk("hostA"), mk("hostB"));

    let tampered = tempfile::NamedTempFile::new().unwrap();
    let kh_lines: Vec<String> = std::fs::read_to_string(&ep_a.known_hosts)
        .unwrap()
        .lines()
        .map(str::to_owned)
        .collect();
    let forged = kh_lines[1].replace(&format!(":{}", ep_b.port), &format!(":{}", ep_a.port));
    std::fs::write(tampered.path(), format!("{forged}\n")).unwrap();
    let bad_ep = LiveSshEndpoint {
        host: ep_a.host.clone(),
        port: ep_a.port,
        user: ep_a.user.clone(),
        key_path: ep_a.key_path.clone(),
        known_hosts: tampered.path().to_str().unwrap().into(),
    };
    assert!(connect_real_ssh_daemon(&bad_ep, "u-e2e", "badkey01").is_err());

    let (client_a, hello_a) = connect_real_ssh_daemon(&ep_a, "u-e2e", "nonceA01").unwrap();
    assert!(connect_real_ssh_daemon(&ep_a, "forged-other-user", "forged01").is_err());
    let (client_b, hello_b) = connect_real_ssh_daemon(&ep_b, "u-e2e", "nonceB01").unwrap();
    assert_ne!(hello_a["runnerInstanceId"], hello_b["runnerInstanceId"]);

    let repo_a = wait_register_repo(&client_a, "/home/execuser/conflict-repo", "reg-a");
    let repo_b = wait_register_repo(&client_b, "/home/execuser/conflict-repo", "reg-b");
    assert!(!repo_a.is_empty() && !repo_b.is_empty());

    let file_a = client_a
        .call(
            "read_file",
            json!({ "path": "/home/execuser/conflict-repo/README.md" }),
            "r-a",
            10_000,
        )
        .unwrap();
    let file_b = client_b
        .call(
            "read_file",
            json!({ "path": "/home/execuser/conflict-repo/README.md" }),
            "r-b",
            10_000,
        )
        .unwrap();
    assert_eq!(file_a["content"].as_str().unwrap().trim(), "FROM_HOST_A");
    assert_eq!(file_b["content"].as_str().unwrap().trim(), "FROM_HOST_B");

    drop(client_a);
    let still_b = client_b
        .call(
            "read_file",
            json!({ "path": "/home/execuser/conflict-repo/README.md" }),
            "r-b2",
            10_000,
        )
        .unwrap();
    assert_eq!(still_b["content"].as_str().unwrap().trim(), "FROM_HOST_B");
    let (_client_a2, hello_a2) = connect_real_ssh_daemon(&ep_a, "u-e2e", "nonceA02").unwrap();
    assert_eq!(hello_a["runnerInstanceId"], hello_a2["runnerInstanceId"]);
}

#[test]
fn ubuntu_vm_ssh_project_git_pty_memory_restart_and_detached_loop() {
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
    let slug = format!("ssh-vm-e2e-{}", chrono::Utc::now().timestamp_millis());
    ssh_live_e2e_support::sandbox_fixture::init_vm_git_repo(&slug);
    let (client, _) = connect_real_ssh_daemon(&ep, "u-vm", "vm0001").unwrap();
    let home_browse = client
        .call("browse_host_dir", json!({}), "br-0", 10_000)
        .unwrap();
    let exec_home = home_browse["homePath"].as_str().unwrap();
    let repo_path = format!("{exec_home}/projects/{slug}");
    let browse = client
        .call(
            "browse_host_dir",
            json!({ "path": format!("{exec_home}/projects") }),
            "br-1",
            10_000,
        )
        .unwrap();
    assert!(browse["entries"].is_array());
    let repo_id = wait_register_repo(&client, &repo_path, "reg-vm");
    let (thread_id, wt_path) = ensure_worktree_thread(&client, &repo_id);
    let readme = format!("{wt_path}/README.md");
    client
        .call(
            "write_file",
            json!({ "path": readme, "content": "# SSH VM E2E\nhello-ubuntu\n" }),
            "w-1",
            10_000,
        )
        .unwrap();
    let read_back = client
        .call("read_file", json!({ "path": readme }), "rf-1", 10_000)
        .unwrap();
    assert_eq!(read_back["content"], "# SSH VM E2E\nhello-ubuntu\n");
    let link = client
        .call(
            "resolve_workspace_file_link",
            json!({ "thread_id": thread_id, "relative_path": "README.md" }),
            "lnk-1",
            10_000,
        )
        .unwrap();
    assert!(link["path"].as_str().unwrap().ends_with("README.md"));
    let git_snap = client
        .call(
            "git_status",
            json!({ "worktree_path": wt_path }),
            "g-1",
            10_000,
        )
        .unwrap();
    assert!(git_snap.is_object() || git_snap.is_array());

    let events_rx = client.take_events().unwrap();
    client.subscribe("pty-data").unwrap();
    let pty_id = format!(
        "pty-vm-{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_millis()
    );
    client
        .stream_call(
            "pty_create",
            json!({ "id": pty_id, "thread_id": thread_id, "cwd": wt_path, "cols": 80, "rows": 24 }),
        )
        .unwrap();
    client
        .stream_call("pty_write", json!({ "id": pty_id, "data": "uname -srm\n" }))
        .unwrap();
    let mut pty_text = String::new();
    let pty_deadline = Instant::now() + Duration::from_secs(5);
    while Instant::now() < pty_deadline {
        if let Ok(ev) = events_rx.recv_timeout(Duration::from_millis(200)) {
            if ev.name.starts_with("pty-data") {
                pty_text.push_str(&decode_pty_payload(&ev.payload));
                if pty_text.contains("Linux") {
                    break;
                }
            }
        }
    }
    assert!(
        pty_text.contains("Linux"),
        "expected live Linux PTY output, got: {pty_text}"
    );
    let created_note = client
        .call(
            "memory_create",
            json!({
                "operation_id": format!("mem-{pty_id}"),
                "title": "Ubuntu SSH Architecture",
                "body": format!("Persisted on Ubuntu 24.04 systemd runner ({pty_id})."),
                "labels": ["ssh"],
                "scope_kind": "user_global",
                "scope_id": null
            }),
            "m-1",
            15_000,
        )
        .unwrap();
    let note_id = created_note["memory"]["id"]
        .as_str()
        .or_else(|| created_note["id"].as_str())
        .unwrap()
        .to_owned();

    let saved_loop = client
        .call(
            "loop_save",
            json!({
                "action": "create",
                "repository_id": repo_id,
                "name": "Detached Linux Sandbox Loop",
                "goal": "Verify detached Linux execution",
                "schedule": null,
                "time_limit_seconds": 600,
                "settings": { "harnessId": "codex", "modelId": "gpt-5", "isolationMode": "sandbox_per_run", "sandboxProfile": "exec-sandbox-ubuntu24:v1" }
            }),
            "lp-1",
            10_000,
        )
        .unwrap();
    let loop_id = saved_loop["id"]
        .as_str()
        .or_else(|| saved_loop["loopId"].as_str())
        .unwrap()
        .to_owned();
    let run_req = format!("req-detached-{loop_id}");
    let run_receipt = client
        .call(
            "loop_run_start",
            json!({ "loop_id": loop_id, "request_id": run_req }),
            "lrs-1",
            10_000,
        )
        .unwrap();
    let run_id = run_receipt["runId"].as_str().unwrap().to_owned();
    let retry_receipt = client
        .call(
            "loop_run_start",
            json!({ "loop_id": loop_id, "request_id": run_req }),
            "lrs-retry",
            10_000,
        )
        .unwrap();
    assert_eq!(retry_receipt["runId"].as_str(), Some(run_id.as_str()));

    drop(client);
    assert!(Command::new("limactl")
        .args([
            "shell",
            "exec-ubuntu-2404-aarch64",
            "--",
            "systemctl",
            "--user",
            "restart",
            "execd.service"
        ])
        .status()
        .unwrap()
        .success());
    let deadline = Instant::now() + Duration::from_secs(10);
    let client_after = loop {
        if let Ok((c, _)) = connect_real_ssh_daemon(&ep, "u-vm", "vm0002") {
            break c;
        }
        assert!(
            Instant::now() < deadline,
            "execd did not recover after systemd restart"
        );
        std::thread::sleep(Duration::from_millis(250));
    };
    let fetched = client_after
        .call("memory_get", json!({ "memory_id": note_id }), "m-2", 15_000)
        .unwrap();
    assert!(serde_json::to_string(&fetched)
        .unwrap()
        .contains("Ubuntu SSH Architecture"));
    let run_page = client_after
        .call(
            "loop_run_get",
            json!({ "loop_id": loop_id, "run_id": run_id }),
            "lrg-1",
            10_000,
        )
        .unwrap();
    assert_eq!(run_page["loop"]["isolationMode"], "sandbox_per_run");
    assert_eq!(run_page["run"]["isolationMode"], "sandbox_per_run");
}
