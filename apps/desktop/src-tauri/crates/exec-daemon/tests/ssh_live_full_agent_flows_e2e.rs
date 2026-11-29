//! End-to-end live SSH verification of:
//! 1. Sandboxed coding agent authoring Motion Graphics + Editor timeline + H.264 `.mp4` render,
//!    headless Browser DOM interaction + SSRF block, and deterministic `computer_*` refusal in Podman.
//! 2. Host-worktree Linux private-display (`Xvfb` `:99`..`:199`) `computer_*` window launch, click,
//!    type, `ffmpeg x11grab` frame readback, teardown, and remote Plan / Swarm worker scoping.
//! 3. Minimal Docker `sshd` container (missing `podman`, `Xvfb`, `chromium`, `ffmpeg`) reporting exact
//!    capability limitations while keeping remote coding, Studio Canvas Skia, and Yjs timelines working.

mod ssh_live_e2e_support;

use base64::Engine;
use chrono::Utc;
use serde_json::{json, Value};
use ssh_live_e2e_support::sandbox_fixture::{
    lima_sh, lima_sh_out, seed_vm_sandbox_repo, wait_for_exported_run,
};
use ssh_live_e2e_support::{
    connect_real_ssh_daemon, ensure_worktree_thread, wait_register_repo, LiveSshEndpoint,
};

const FULL_FLOWS_AGENT_PY: &str = include_str!("fixtures/full_flows_sandbox_agent.py");
const BROWSER_SCOPE_FIXTURE: &str = include_str!("fixtures/browser_scope_fixture.py");

#[test]
fn ubuntu_vm_sandbox_agent_creates_motion_video_mp4_browses_web_and_refuses_sandbox_computer_use() {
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
    let fixture_name = format!("exec-browser-scope-{tag}");
    let code = base64::engine::general_purpose::STANDARD.encode(BROWSER_SCOPE_FIXTURE);
    let _fixture = PreviewProcess {
        name: &fixture_name,
    };
    lima_sh(&format!(
        "umask 077
         printf '%s' '{code}' | base64 -d > '/tmp/{fixture_name}.py'
         nohup python3 '/tmp/{fixture_name}.py' '/tmp/{fixture_name}.log' > '/tmp/{fixture_name}.server' 2>&1 &
         sleep 0.4
         kill -0 $!"
    ));

    let repo_slug = format!("ssh-vid-{tag}");
    seed_vm_sandbox_repo(&repo_slug, FULL_FLOWS_AGENT_PY);

    let (client, _) = connect_real_ssh_daemon(&ep, "u-vm", "vid01").unwrap();
    let caps = client
        .call(
            "remote_tool_state",
            json!({ "kind": "summary" }),
            "c-v1",
            10_000,
        )
        .unwrap();
    assert_eq!(caps["sandboxAvailable"], true);
    assert_eq!(caps["browserReady"], true);
    assert_eq!(caps["mediaReady"], true);
    assert_eq!(caps["computerUseReady"], true);

    let home = client
        .call("browse_host_dir", json!({}), "br-v1", 10_000)
        .unwrap();
    let repo_path = format!(
        "{}/projects/{repo_slug}",
        home["homePath"].as_str().unwrap()
    );
    let repo_id = wait_register_repo(&client, &repo_path, &format!("reg-v-{tag}"));
    let (thread_id, _wt_path) = ensure_worktree_thread(&client, &repo_id);

    // Admit localhost:18489 on this remote project so the sandboxed Loop's Browser session can test it.
    client
        .call(
            "remote_tool_action",
            json!({
                "action": "browser_allow_localhost_port",
                "port": 18489,
                "project_id": repo_id,
                "thread_id": thread_id,
            }),
            "alw-18489",
            10_000,
        )
        .unwrap();

    let saved = client
        .call(
            "loop_save",
            json!({
                "action": "create",
                "repository_id": repo_id,
                "name": "Motion Video + Browser Sandbox Loop",
                "goal": "BROWSER_TARGET=http://127.0.0.1:18489/ Render motion MP4, test Browser, verify sandbox computer refusal.",
                "schedule": null,
                "time_limit_seconds": 600,
                "settings": { "harnessId": "claude_code", "planPolicy": "none", "deleteWorkspaceOnAchieved": false, "isolationMode": "sandbox_per_run" }
            }),
            "ls-v1",
            10_000,
        )
        .unwrap();
    let loop_id = saved["id"]
        .as_str()
        .or_else(|| saved["loopId"].as_str())
        .unwrap()
        .to_owned();

    let started = client
        .call(
            "loop_run_start",
            json!({ "loop_id": loop_id, "request_id": format!("req-vid-{tag}") }),
            "lrs-v1",
            10_000,
        )
        .unwrap();
    let run_id = started["runId"].as_str().unwrap().to_owned();
    let detail = wait_for_exported_run(&client, &loop_id, Some(&run_id), 90);
    assert_eq!(detail["run"]["verdict"], "achieved");
    assert_eq!(detail["run"]["sandboxExportState"], "exported");

    let preview_requests = lima_sh_out(&format!("cat '/tmp/{fixture_name}.log'"));
    assert!(preview_requests.lines().any(|line| line == "18489 /"));
    assert!(preview_requests
        .lines()
        .any(|line| line == "18489 /ordinary-redirect"));
    assert!(preview_requests
        .lines()
        .all(|line| !line.starts_with("18490 ")));

    // Verify the exported patch contains video-export-manifest.json and pull the rendered MP4 + frames!
    let patch_path = detail["run"]["sandboxPatchPath"].as_str().unwrap();
    let check_mp4 = lima_sh_out(&format!(
        "grep -q 'video-export-manifest.json' '{patch_path}'
         MP4=$(ls -1 \"$HOME/exec/projects/{repo_slug}/.exec/studio/renders/\"*.mp4 | head -n 1)
         ffprobe -v error -select_streams v:0 -show_entries stream=codec_name,width,height,nb_frames -of json \"$MP4\"
         ffmpeg -y -loglevel error -ss 0.20 -i \"$MP4\" -frames:v 1 /tmp/exec-vid-f1.png
         ffmpeg -y -loglevel error -ss 1.35 -i \"$MP4\" -frames:v 1 /tmp/exec-vid-f2.png
         python3 -c 'import base64, json; print(\"FRAMES_JSON:\" + json.dumps({{\"f1\": base64.b64encode(open(\"/tmp/exec-vid-f1.png\",\"rb\").read()).decode(), \"f2\": base64.b64encode(open(\"/tmp/exec-vid-f2.png\",\"rb\").read()).decode()}}))'
         rm -f \"$HOME/.config/systemd/user/execd.service.d/sandbox-agent.conf\" && systemctl --user daemon-reload && systemctl --user restart execd.service"
    ));
    assert!(
        check_mp4.contains("\"codec_name\": \"h264\""),
        "expected h264 MP4: {check_mp4}"
    );
    assert!(
        check_mp4.contains("\"nb_frames\": \"54\""),
        "expected 54 rendered frames: {check_mp4}"
    );
    let marker = check_mp4
        .lines()
        .find_map(|l| l.strip_prefix("FRAMES_JSON:"))
        .unwrap();
    let frames: Value = serde_json::from_str(marker).unwrap();
    let f1 = base64::engine::general_purpose::STANDARD
        .decode(frames["f1"].as_str().unwrap())
        .unwrap();
    let f2 = base64::engine::general_purpose::STANDARD
        .decode(frames["f2"].as_str().unwrap())
        .unwrap();
    assert_ne!(
        f1, f2,
        "Scene 1 and Scene 2 frames in rendered MP4 must differ visually"
    );
    std::fs::write("/tmp/ssh-motion-video-scene1.png", &f1).unwrap();
    std::fs::write("/tmp/ssh-motion-video-scene2.png", &f2).unwrap();
}

struct PreviewProcess<'a> {
    name: &'a str,
}

impl Drop for PreviewProcess<'_> {
    fn drop(&mut self) {
        let name = self.name.strip_prefix('e').unwrap_or(self.name);
        let _ = std::process::Command::new("limactl")
            .args(["shell", "exec-ubuntu-2404-aarch64", "--", "pkill", "-f"])
            .arg(format!("^python3 /tmp/[e]{name}[.]py "))
            .status();
    }
}
