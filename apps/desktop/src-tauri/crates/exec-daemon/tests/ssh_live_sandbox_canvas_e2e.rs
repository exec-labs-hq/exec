//! Live SSH E2E proving detached scheduled `SandboxPerRun` Loop execution on Ubuntu 24.04
//! with real Rootless Podman, `/usr/local/bin/exec-mcp`, `studio/host.mjs` Yjs + Skia PNG,
//! `exec-memoryd` `memory_retrieve`/`memory_remember`, `artifact_write`, custom MCP scope deny,
//! bounded git patch export, second-run fresh container continuity, and optimistic read_ref fencing.

mod ssh_live_e2e_support;

use std::time::Duration;

use base64::Engine;
use chrono::{Timelike, Utc};
use serde_json::{json, Value};
use ssh_live_e2e_support::sandbox_fixture::{lima_sh, seed_vm_sandbox_repo, wait_for_exported_run};
use ssh_live_e2e_support::{
    connect_real_ssh_daemon, ensure_worktree_thread, wait_register_repo, LiveSshEndpoint,
};

const SANDBOX_AGENT_PY: &str = include_str!("fixtures/sandbox_agent.py");
#[test]
fn ubuntu_vm_detached_scheduled_sandbox_loop_executes_real_canvas_memory_artifact_and_patch_export()
{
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

    let tag = Utc::now().timestamp_millis();
    let repo_slug = format!("ssh-sbx-{tag}");
    seed_vm_sandbox_repo(&repo_slug, SANDBOX_AGENT_PY);
    let (client, _) = connect_real_ssh_daemon(&ep, "u-vm", "sbx01").unwrap();
    let caps = client
        .call(
            "remote_tool_state",
            json!({ "kind": "summary" }),
            "caps-1",
            10_000,
        )
        .unwrap();
    assert_eq!(caps["sandboxAvailable"], true);
    assert_eq!(caps["studioReady"], true);
    client
        .call("orchestration_install_skills", json!({}), "sk-sbx", 10_000)
        .unwrap();
    let home = client
        .call("browse_host_dir", json!({}), "br-sbx", 10_000)
        .unwrap();
    let repo_path = format!(
        "{}/projects/{repo_slug}",
        home["homePath"].as_str().unwrap()
    );
    let repo_id = wait_register_repo(&client, &repo_path, &format!("reg-{tag}"));
    let (_thread_id, wt_path) = ensure_worktree_thread(&client, &repo_id);

    let seeded_mem = client
        .call(
            "memory_create",
            json!({
                "operation_id": format!("mem-seed-{tag}"),
                "title": "SSH Sandbox Security Contract",
                "body": "Podman drops ALL capabilities and mounts only /workspace plus /run/exec/mcp.sock.",
                "labels": ["ssh", "security"],
                "scope_kind": "project",
                "scope_id": repo_id,
            }),
            "mc-sbx-1",
            15_000,
        )
        .unwrap();
    let mem_id = seeded_mem["id"]
        .as_str()
        .or_else(|| seeded_mem["memory"]["id"].as_str())
        .unwrap_or_else(|| panic!("unexpected memory_create response: {seeded_mem}"))
        .to_owned();
    let read_ref = seeded_mem
        .get("read_ref")
        .or_else(|| seeded_mem.pointer("/memory/read_ref"))
        .cloned()
        .unwrap();
    let upd_ok = client
        .call(
            "memory_update",
            json!({
                "memory_id": mem_id,
                "read_ref": read_ref,
                "operation_id": format!("mem-upd-{tag}"),
                "title": "SSH Sandbox Security Contract",
                "body": "Podman drops ALL capabilities and mounts only /workspace plus /run/exec/mcp.sock (v2).",
                "labels": ["ssh", "security"],
                "scope_kind": "project",
                "scope_id": repo_id,
            }),
            "mu-sbx-1",
            15_000,
        )
        .unwrap();
    assert_ne!(
        upd_ok["outcome"], "conflict",
        "fresh read_ref update failed: {upd_ok}"
    );
    let stale_conflict = client.call(
        "memory_update",
        json!({
            "memory_id": mem_id,
            "read_ref": read_ref,
            "operation_id": format!("mem-stale-{tag}"),
            "title": "SSH Sandbox Security Contract",
            "body": "stale overwrite must fail",
            "labels": ["ssh", "security"],
            "scope_kind": "project",
            "scope_id": repo_id,
        }),
        "mu-sbx-stale",
        15_000,
    );
    assert!(stale_conflict.is_err() || stale_conflict.unwrap()["outcome"] == "conflict");

    let now = Utc::now();
    let next_due = (if now.second() < 50 {
        now + chrono::Duration::seconds(60)
    } else {
        now + chrono::Duration::seconds(120)
    })
    .with_second(0)
    .unwrap()
    .with_nanosecond(0)
    .unwrap();
    let hh_mm = format!("{:02}:{:02}", next_due.hour(), next_due.minute());
    let saved = client
        .call(
            "loop_save",
            json!({
                "action": "create",
                "repository_id": repo_id,
                "name": "Detached Scheduled Podman Canvas Loop",
                "goal": "Audit repo in Rootless Podman, draw Skia architecture diagram, write memory and artifact.",
                "schedule": { "times": [hh_mm], "weekdays": 127, "timezone": "UTC" },
                "time_limit_seconds": 600,
                "plan_ref": null,
                "settings": {
                    "harnessId": "claude_code",
                    "modelId": "claude-sonnet-4-5",
                    "effort": "high",
                    "planPolicy": "none",
                    "deleteWorkspaceOnAchieved": false,
                    "isolationMode": "sandbox_per_run",
                    "sandboxProfile": "exec-sandbox-ubuntu24:v1"
                }
            }),
            "ls-sbx-1",
            15_000,
        )
        .unwrap();
    let loop_id = saved["id"].as_str().unwrap().to_owned();
    client
        .call(
            "loop_mcp_grant_upsert",
            json!({
                "loopId": loop_id,
                "serverId": "linear",
                "transport": "http",
                "endpointOrCommand": "https://mcp.linear.app/sse",
                "allowedEffects": ["list_issues"],
            }),
            "lg-sbx-1",
            10_000,
        )
        .unwrap();

    // Disconnect ALL SSH sessions BEFORE the scheduled wall-clock minute arrives!
    drop(client);
    let wait_secs = ((next_due.timestamp() - Utc::now().timestamp()).max(2) + 8) as u64;
    std::thread::sleep(Duration::from_secs(wait_secs));

    let (after, _) = connect_real_ssh_daemon(&ep, "u-vm", "sbx02").unwrap();
    let run_detail = wait_for_exported_run(&after, &loop_id, None, 60);
    let cid_1 = run_detail["run"]["sandboxContainerId"]
        .as_str()
        .unwrap()
        .to_owned();
    assert!(cid_1.len() >= 12);
    assert_eq!(run_detail["run"]["sandboxExportState"], "exported");
    assert!(run_detail["run"]["sandboxPatchPath"]
        .as_str()
        .unwrap()
        .ends_with("changes.patch"));

    let run_tid = run_detail["workspace"]["threadId"].as_str().unwrap();
    let run_cid = run_detail["workspace"]["conversationId"].as_str().unwrap();
    let arts = after
        .call(
            "remote_tool_state",
            json!({ "kind": "artifacts", "threadId": run_tid, "conversationId": run_cid }),
            "rts-a1",
            15_000,
        )
        .unwrap();
    assert!(serde_json::to_string(&arts)
        .unwrap()
        .contains("SSH Sandbox Architecture Audit"));
    let canvases = after
        .call(
            "remote_tool_state",
            json!({ "kind": "canvas", "threadId": run_tid, "projectId": repo_id }),
            "rts-c1",
            15_000,
        )
        .unwrap();
    let c_id = canvases["studio"]["canvases"][0]["canvas"]
        .as_str()
        .unwrap()
        .to_owned();
    let c_full = after
        .call(
            "remote_tool_state",
            json!({ "kind": "canvas", "threadId": run_tid, "projectId": repo_id, "canvasId": c_id }),
            "rts-c2",
            15_000,
        )
        .unwrap();
    let png_b64 = c_full["studio"]["activeProject"]["screenshotBase64"]
        .as_str()
        .expect("screenshotBase64");
    let png_bytes = base64::engine::general_purpose::STANDARD
        .decode(png_b64)
        .unwrap();
    assert!(png_bytes.starts_with(b"\x89PNG\r\n\x1a\n") && png_bytes.len() > 8_000);
    std::fs::write("/tmp/ssh-sandbox-canvas-proof.png", &png_bytes).unwrap();

    let _ = after.call(
        "memory_reindex_start",
        json!({ "project_id": repo_id }),
        "mri-sbx",
        10_000,
    );
    let mem_md = after
        .call(
            "read_file",
            json!({ "path": format!("{repo_path}/.exec/memory/MEMORY.md") }),
            "rf-mem",
            10_000,
        )
        .unwrap();
    assert!(mem_md["content"]
        .as_str()
        .unwrap()
        .contains("Verified Sandbox Canvas Architecture"));
    let host_src = after
        .call(
            "read_file",
            json!({ "path": format!("{wt_path}/src/sandbox.ts") }),
            "rf-sbx",
            10_000,
        )
        .unwrap();
    assert!(
        !host_src["content"]
            .as_str()
            .unwrap()
            .contains("VERIFIED_IN_PODMAN"),
        "host checkout must stay clean"
    );
    let idem_req = format!("idem-req-{}", chrono::Utc::now().timestamp_millis());
    let r2_first = after
        .call(
            "loop_run_start",
            json!({ "loop_id": loop_id, "request_id": idem_req }),
            "lrs-1",
            10_000,
        )
        .unwrap();
    let r2_dup = after
        .call(
            "loop_run_start",
            json!({ "loop_id": loop_id, "request_id": idem_req }),
            "lrs-2",
            10_000,
        )
        .unwrap();
    assert_eq!(r2_first["admitted"], true);
    assert_eq!(r2_first["runId"], r2_dup["runId"]);
    let run2_id = r2_first["runId"].as_str().unwrap().to_owned();
    let det2 = wait_for_exported_run(&after, &loop_id, Some(&run2_id), 45);
    assert_eq!(det2["run"]["verdict"], "achieved");
    let cid_2 = det2["run"]["sandboxContainerId"]
        .as_str()
        .unwrap()
        .to_owned();
    assert!(!cid_2.is_empty() && cid_2 != cid_1);

    lima_sh("rm -f \"$HOME/.config/systemd/user/execd.service.d/sandbox-agent.conf\" && systemctl --user daemon-reload && systemctl --user restart execd.service");
}
