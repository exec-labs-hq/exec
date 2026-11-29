//! Ordinary delegated review and output recovery over real SSH and rootless Podman.

mod ssh_live_e2e_support;

use std::sync::Mutex;
use std::thread;
use std::time::{Duration, Instant};

use chrono::Utc;
use exec_daemon::client::DaemonClient;
use serde_json::{json, Value};
use ssh_live_e2e_support::sandbox_fixture::{
    lima_sh, lima_sh_out, seed_vm_sandbox_repo, wait_for_exported_run,
};
use ssh_live_e2e_support::{
    connect_real_ssh_daemon, ensure_worktree_thread, wait_register_repo, LiveSshEndpoint,
};

const SWARM_AGENT: &str = include_str!("fixtures/sandbox_swarm_agent.py");
const RECOVERY_AGENT: &str = include_str!("fixtures/sandbox_export_recovery_agent.py");
const RECOVERY_OUTPUT_BYTES: u64 = 512 * 1024 * 1024 + 1;

// Both cases replace the same test agent script and restart the guest daemon.
static GUEST: Mutex<()> = Mutex::new(());

fn live_endpoint() -> Option<LiveSshEndpoint> {
    let fixture = std::env::var("EXEC_LIMA_LIVE_JSON").ok()?;
    let vm: Value = serde_json::from_str(&fixture).unwrap();
    Some(LiveSshEndpoint {
        host: vm["host"].as_str().unwrap().into(),
        port: vm["port"].as_u64().unwrap() as u16,
        user: vm["user"].as_str().unwrap().into(),
        key_path: vm["keyPath"].as_str().unwrap().into(),
        known_hosts: "/tmp/exec-lima-known-hosts".into(),
    })
}

struct SandboxSshRun {
    client: DaemonClient,
    loop_id: String,
    run_id: String,
}

fn start_sandbox_run(
    endpoint: &LiveSshEndpoint,
    case: &str,
    agent: &str,
    name: &str,
    goal: &str,
    install_swarm: bool,
) -> SandboxSshRun {
    let tag = Utc::now().timestamp_millis();
    let slug = format!("ssh-sandbox-{case}-{tag}");
    seed_vm_sandbox_repo(&slug, agent);
    let nonce = format!("{case}-{tag}");
    let (client, _) = connect_real_ssh_daemon(endpoint, "u-vm", &nonce).unwrap();
    let home = client
        .call("browse_host_dir", json!({}), "sandbox-home", 10_000)
        .unwrap();
    let repo_path = format!("{}/projects/{slug}", home["homePath"].as_str().unwrap());
    let repo_id = wait_register_repo(&client, &repo_path, &format!("sandbox-register-{nonce}"));
    let _checkout = ensure_worktree_thread(&client, &repo_id);
    if install_swarm {
        enable_swarm_fixture_harness();
        client
            .call(
                "orchestration_install_skills",
                json!({}),
                "sandbox-skills",
                10_000,
            )
            .unwrap();
    }
    let saved = client
        .call(
            "loop_save",
            json!({
                "action": "create",
                "repository_id": repo_id,
                "name": name,
                "goal": goal,
                "schedule": null,
                "time_limit_seconds": 600,
                "settings": {
                    "harnessId": "claude_code",
                    "planPolicy": "none",
                    "isolationMode": "sandbox_per_run",
                    "deleteWorkspaceOnAchieved": !install_swarm
                }
            }),
            "sandbox-loop",
            10_000,
        )
        .unwrap();
    let loop_id = saved["id"].as_str().unwrap().to_owned();
    let started = client
        .call(
            "loop_run_start",
            json!({ "loop_id": loop_id, "request_id": format!("sandbox-run-{nonce}") }),
            "sandbox-start",
            10_000,
        )
        .unwrap();
    let run_id = started["runId"].as_str().unwrap().to_owned();
    SandboxSshRun {
        client,
        loop_id,
        run_id,
    }
}

fn enable_swarm_fixture_harness() {
    // Swarm requires an explicit worker harness preference for the authenticated fixture user.
    lima_sh(
        r#"python3 - <<'PYTHON'
from pathlib import Path
import sqlite3

db = Path.home() / ".local/share/exec/data/exec.db"
assert db.resolve(strict=True) == db
with sqlite3.connect(f"{db.as_uri()}?mode=rw", uri=True, timeout=5) as connection:
    updated = connection.execute(
        "INSERT INTO harness_enablements (user_id, harness_id, enabled, updated_at) "
        "SELECT id, ?, 1, unixepoch() FROM users WHERE id = ? "
        "ON CONFLICT (user_id, harness_id) DO UPDATE "
        "SET enabled = excluded.enabled, updated_at = excluded.updated_at",
        ("claude_code", "u-vm"),
    )
    assert updated.rowcount == 1, "authenticated Swarm fixture user is absent"
PYTHON"#,
    );
}

#[test]
fn ubuntu_ssh_sandbox_swarm_worker_reads_an_independent_scoped_snapshot() {
    let Some(endpoint) = live_endpoint() else {
        return;
    };
    let _guard = GUEST.lock().unwrap_or_else(|error| error.into_inner());
    let run = start_sandbox_run(
        &endpoint,
        "swarm",
        SWARM_AGENT,
        "Sandbox Swarm Snapshot Check",
        "Delegate a review of the sandbox workspace to a read-only worker.",
        true,
    );
    let details = wait_for_exported_run(&run.client, &run.loop_id, Some(&run.run_id), 90);
    assert_eq!(details["run"]["verdict"], "achieved");
    let patch = details["run"]["sandboxPatchPath"].as_str().unwrap();
    assert!(
        patch.starts_with('/')
            && patch
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || b"/-._".contains(&byte))
    );
    let patch_has_parent_file = lima_sh_out(&format!(
        "grep -F -- 'swarm-parent-observation.txt' '{patch}'"
    ));
    assert!(patch_has_parent_file.contains("swarm-parent-observation.txt"));
}

#[test]
fn ubuntu_ssh_sandbox_failed_export_retains_exact_run_workspace() {
    let Some(endpoint) = live_endpoint() else {
        return;
    };
    let _guard = GUEST.lock().unwrap_or_else(|error| error.into_inner());
    let run = start_sandbox_run(
        &endpoint,
        "export-recovery",
        RECOVERY_AGENT,
        "Sandbox Export Recovery Check",
        "Create a large sparse fixture and report the work as complete.",
        false,
    );
    let details = wait_for_failed_export(&run);
    assert_eq!(details["loop"]["id"], run.loop_id);
    assert_eq!(details["run"]["id"], run.run_id);
    assert_eq!(details["run"]["phase"], "settled");
    assert_eq!(details["run"]["outcome"], "succeeded");
    assert_eq!(details["run"]["verdict"], "achieved");
    assert!(details["run"]["sandboxPatchPath"].is_null());

    assert!(
        !run.run_id.is_empty()
            && run
                .run_id
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || b"-_".contains(&byte))
    );
    let relative = format!("sandbox-scratch/{}/workspace", run.run_id);
    let suffix = format!("{relative}.");
    assert!(details["events"].as_array().unwrap().iter().any(|event| {
        event["kind"] == "note"
            && event["code"] == "sandbox_recovery_retained"
            && event["text"]
                .as_str()
                .is_some_and(|message| message.ends_with(&suffix))
    }));

    let retained = lima_sh_out(&format!(
        "workspace=\"$HOME/.local/share/exec/data/{relative}\"\n\
         stat -c '%s' -- \"$workspace/.exec/studio/recovery-fixture.bin\"\n\
         cat -- \"$workspace/export-recovery-note.txt\""
    ));
    assert_eq!(
        retained,
        format!("{RECOVERY_OUTPUT_BYTES}\nCompleted work remains in the sandbox.\n")
    );
}

fn wait_for_failed_export(run: &SandboxSshRun) -> Value {
    let deadline = Instant::now() + Duration::from_secs(90);
    loop {
        let details = run
            .client
            .call(
                "loop_run_get",
                json!({ "loop_id": run.loop_id, "run_id": run.run_id }),
                "sandbox-recovery-status",
                10_000,
            )
            .unwrap();
        let state = details["run"]["sandboxExportState"].as_str();
        if state == Some("failed") {
            return details;
        }
        assert_ne!(state, Some("exported"), "oversized output was exported");
        assert!(
            Instant::now() < deadline,
            "Run {} did not report a failed export. Last Run state was {}",
            run.run_id,
            details["run"]
        );
        thread::sleep(Duration::from_millis(500));
    }
}
