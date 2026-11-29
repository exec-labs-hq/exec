//! Live SSH E2E proving:
//! 1. Host-worktree Linux private-display (`Xvfb` `:99`..`:199`) `computer_*` window launch, click,
//!    type, `ffmpeg x11grab` frame readback, shell/missing-app refusals, and teardown.
//! 2. Minimal Docker `sshd` container (missing `podman`, `Xvfb`, `chromium`, `ffmpeg`) reporting exact
//!    capability limitations while keeping remote coding, files, and Git working cleanly.

mod ssh_live_e2e_support;

use std::process::Command;

use base64::Engine;
use chrono::Utc;
use serde_json::{json, Value};
use ssh_live_e2e_support::sandbox_fixture::lima_sh_out;
use ssh_live_e2e_support::{
    connect_real_ssh_daemon, ensure_worktree_thread, wait_register_repo, LiveSshEndpoint,
};

#[test]
fn ubuntu_vm_host_agent_drives_private_xvfb_window_and_verifies_refusals() {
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
    let slug = format!("ssh-cua-{tag}");
    ssh_live_e2e_support::sandbox_fixture::init_vm_git_repo(&slug);

    let (client, _) = connect_real_ssh_daemon(&ep, "u-vm", "cua01").unwrap();
    let home = client
        .call("browse_host_dir", json!({}), "br-c1", 10_000)
        .unwrap();
    let repo_path = format!("{}/projects/{slug}", home["homePath"].as_str().unwrap());
    let repo_id = wait_register_repo(&client, &repo_path, &format!("reg-c-{tag}"));
    let (thread_id, _) = ensure_worktree_thread(&client, &repo_id);

    let state = client
        .call(
            "remote_tool_action",
            json!({ "action": "computer_set_opt_in", "enabled": true, "consent": true, "thread_id": thread_id }),
            "cua-on",
            10_000,
        )
        .unwrap();
    assert_eq!(state["ready"], true);
    assert_eq!(state["optInEnabled"], true);

    let cua_out = lima_sh_out(&format!(
        "python3 -c '
import base64, hashlib, json, os, sqlite3, subprocess, time
db = sqlite3.connect(os.path.expanduser(\"~/.local/share/exec/data/exec.db\"))
now_ms = int(time.time() * 1000)
conv_id, tok = \"conv_cua_{tag}\", \"tok_cua_{tag}_secret\"
tok_hash = hashlib.sha256(tok.encode()).hexdigest()
db.execute(\"INSERT INTO conversations (id, thread_id, user_id, title, harness_id, title_source, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)\", (conv_id, \"{thread_id}\", \"u-vm\", \"CUA Host Chat\", \"claude_code\", \"generated\", now_ms, now_ms))
db.execute(\"INSERT INTO mcp_conversation_capabilities (conversation_id, token_sha256, user_id, thread_id, run_id, orchestration, issued_at_ms, expires_at_ms, external_session_id) VALUES (?, ?, ?, ?, NULL, ?, ?, ?, NULL)\", (conv_id, tok_hash, \"u-vm\", \"{thread_id}\", \"none\", now_ms, now_ms + 600000))
db.commit()
env = dict(os.environ, EXEC_MCP_SOCKET=os.path.expanduser(\"~/.local/share/exec/data/mcp.sock\"), EXEC_MCP_TOKEN=tok)
p = subprocess.Popen([os.path.expanduser(\"~/.local/share/exec/runner/current/bin/exec-mcp\")], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, bufsize=1, env=env)
seq = 0
def rpc(m, prm=None):
    global seq; seq += 1
    msg = {{\"jsonrpc\": \"2.0\", \"id\": seq, \"method\": m}}
    if prm is not None: msg[\"params\"] = prm
    p.stdin.write(json.dumps(msg) + \"\\n\"); p.stdin.flush()
    while True:
        r = json.loads(p.stdout.readline())
        if r.get(\"id\") == seq: return r
rpc(\"initialize\", {{\"protocolVersion\": \"2024-11-05\", \"capabilities\": {{}}, \"clientInfo\": {{\"name\": \"cua\", \"version\": \"1.0\"}}}})
p.stdin.write(json.dumps({{\"jsonrpc\": \"2.0\", \"method\": \"notifications/initialized\"}}) + \"\\n\"); p.stdin.flush()

bad_sh = rpc(\"tools/call\", {{\"name\": \"computer_open\", \"arguments\": {{\"app\": \"sh\"}}}})
assert bad_sh[\"result\"][\"isError\"] is True, bad_sh
bad_missing = rpc(\"tools/call\", {{\"name\": \"computer_open\", \"arguments\": {{\"app\": \"nonexistent-gui-app\"}}}})
assert bad_missing[\"result\"][\"isError\"] is True and bad_missing[\"result\"][\"structuredContent\"][\"code\"] == \"not_allowed\", bad_missing

opened = rpc(\"tools/call\", {{\"name\": \"computer_open\", \"arguments\": {{\"app\": \"browser\"}}}})
assert not opened[\"result\"].get(\"isError\"), opened
disp = json.loads(opened[\"result\"][\"content\"][0][\"text\"])[\"display\"]
assert int(disp.lstrip(\":\")) >= 99, disp

def capture_pad():
    deadline = time.monotonic() + 12
    while time.monotonic() < deadline:
        frame = rpc(\"tools/call\", {{\"name\": \"computer_frame\", \"arguments\": {{}}}})
        assert not frame[\"result\"].get(\"isError\"), frame
        img = next(c[\"data\"] for c in frame[\"result\"][\"content\"] if c.get(\"type\") == \"image\")
        pixels = subprocess.check_output([
            \"/usr/bin/ffmpeg\", \"-v\", \"error\", \"-i\", \"pipe:0\", \"-vf\",
            \"scale=32:20:flags=area\", \"-frames:v\", \"1\", \"-f\", \"rawvideo\",
            \"-pix_fmt\", \"rgb24\", \"pipe:1\",
        ], input=base64.b64decode(img, validate=True), timeout=3)
        pad_color = (15, 23, 42)
        matching = sum(
            max(abs(a - b) for a, b in zip(pixels[i:i+3], pad_color)) <= 8
            for i in range(0, len(pixels), 3)
        )
        if len(pixels) == 32 * 20 * 3 and matching >= 64:
            return img
        time.sleep(0.15)
    raise AssertionError(\"Chromium did not render the fixture pad on its private display.\")
capture_pad()
assert not rpc(\"tools/call\", {{\"name\": \"computer_click\", \"arguments\": {{\"x\": 220, \"y\": 305}}}})[\"result\"].get(\"isError\")
assert not rpc(\"tools/call\", {{\"name\": \"computer_type\", \"arguments\": {{\"text\": \"EXEC_XVFB_LIVE_OK\"}}}})[\"result\"].get(\"isError\")
img = capture_pad()
print(\"XVFB_SHOT:\" + json.dumps({{\"display\": disp, \"png\": img}}))
p.terminate()
'"
    ));
    let shot_line = cua_out
        .lines()
        .find_map(|l| l.strip_prefix("XVFB_SHOT:"))
        .unwrap();
    let shot_val: Value = serde_json::from_str(shot_line).unwrap();
    let png_bytes = base64::engine::general_purpose::STANDARD
        .decode(shot_val["png"].as_str().unwrap())
        .unwrap();
    assert!(png_bytes.starts_with(b"\x89PNG\r\n\x1a\n") && png_bytes.len() > 24);
    std::fs::write("/tmp/ssh-xvfb-computer-proof.png", &png_bytes).unwrap();

    let stopped = client
        .call(
            "remote_tool_action",
            json!({ "action": "computer_set_opt_in", "enabled": false, "thread_id": thread_id }),
            "cua-off",
            10_000,
        )
        .unwrap();
    assert_eq!(stopped["active"], false);
}

#[test]
fn minimal_docker_sshd_container_reports_missing_capabilities_and_preserves_core_coding() {
    let Ok(summary_path) = std::env::var("EXEC_SSH_FIXTURE_SUMMARY") else {
        return;
    };
    let summary: Value =
        serde_json::from_str(&std::fs::read_to_string(summary_path).unwrap()).unwrap();
    let ep_a = LiveSshEndpoint {
        host: summary["hostA"]["host"].as_str().unwrap().into(),
        port: summary["hostA"]["port"].as_u64().unwrap() as u16,
        user: summary["hostA"]["user"].as_str().unwrap().into(),
        key_path: summary["hostA"]["keyPath"].as_str().unwrap().into(),
        known_hosts: summary["hostA"]["knownHosts"].as_str().unwrap().into(),
    };

    let tag = Utc::now().timestamp_millis();
    let repo_dir = format!("/home/execuser/exec/projects/min-box-{tag}");
    assert!(Command::new("docker")
        .args([
            "exec", "-u", "execuser", "exec-sshd-a", "bash", "-ceu",
            &format!("mkdir -p {repo_dir} && cd {repo_dir} && git init -b main && git config user.email 'a@b.c' && git config user.name 'A' && echo hi > README.md && git add README.md && git commit -m init")
        ])
        .status()
        .unwrap()
        .success());

    let (client, _) = connect_real_ssh_daemon(&ep_a, "u-e2e", "min01").unwrap();
    let caps = client
        .call(
            "remote_tool_state",
            json!({ "kind": "summary" }),
            "c-min",
            10_000,
        )
        .unwrap();
    assert_eq!(caps["sandboxAvailable"], false);
    assert!(caps["sandboxUnavailableReason"]
        .as_str()
        .unwrap()
        .to_ascii_lowercase()
        .contains("podman"));
    assert_eq!(caps["browserReady"], false);
    assert!(caps["browserUnavailableReason"]
        .as_str()
        .unwrap()
        .contains("Chromium"));
    assert_eq!(caps["computerUseReady"], false);
    assert!(caps["computerUseUnavailableReason"]
        .as_str()
        .unwrap()
        .contains("Xvfb"));

    let repo_id = wait_register_repo(&client, &repo_dir, &format!("reg-min-{tag}"));
    let (tid, wt) = ensure_worktree_thread(&client, &repo_id);
    client
        .call(
            "remote_tool_action",
            json!({ "action": "computer_set_opt_in", "enabled": true, "consent": true, "thread_id": tid }),
            "cua-min-on",
            10_000,
        )
        .unwrap();
    let cua_err = client
        .call(
            "remote_tool_action",
            json!({ "action": "computer_screenshot", "thread_id": tid }),
            "cua-min-shot",
            10_000,
        )
        .unwrap_err();
    let err_msg = format!("{cua_err:?}");
    assert!(
        err_msg.contains("Xvfb") || err_msg.contains("computer_open"),
        "expected clear refusal message, got: {err_msg}"
    );
    client
        .call(
            "write_file",
            json!({ "path": format!("{wt}/README.md"), "content": "# Minimal Container Works\n" }),
            "w-min",
            10_000,
        )
        .unwrap();
    let gs = client
        .call(
            "git_status",
            json!({ "worktree_path": wt }),
            "g-min",
            10_000,
        )
        .unwrap();
    assert!(serde_json::to_string(&gs).unwrap().contains("README.md"));
}
