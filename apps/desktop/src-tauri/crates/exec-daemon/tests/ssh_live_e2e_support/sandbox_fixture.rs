//! VM seeding and run polling helpers for `ssh_live_sandbox_canvas_e2e`.

use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use base64::Engine;
use exec_daemon::client::DaemonClient;
use serde_json::{json, Value};

pub fn lima_sh(script: &str) {
    let st = Command::new("limactl")
        .args([
            "shell",
            "exec-ubuntu-2404-aarch64",
            "--",
            "bash",
            "-ceu",
            script,
        ])
        .stdout(Stdio::null())
        .status()
        .expect("limactl shell");
    assert!(st.success(), "limactl shell command failed");
}

#[allow(dead_code)]
pub fn lima_sh_out(script: &str) -> String {
    let out = Command::new("limactl")
        .args([
            "shell",
            "exec-ubuntu-2404-aarch64",
            "--",
            "bash",
            "-ceu",
            script,
        ])
        .output()
        .expect("limactl shell output");
    assert!(
        out.status.success(),
        "limactl shell failed: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8_lossy(&out.stdout).into_owned()
}

pub fn init_vm_git_repo(slug: &str) {
    lima_sh(&format!(
        "mkdir -p \"$HOME/exec/projects/{slug}\" && cd \"$HOME/exec/projects/{slug}\" && git init -b main && git config user.email 'vm@exec.test' && git config user.name 'VM' && echo init > README.md && git add README.md && git commit -m init"
    ));
}

pub fn seed_vm_sandbox_repo(repo_slug: &str, sandbox_agent_py: &str) {
    let py_b64 = base64::engine::general_purpose::STANDARD.encode(sandbox_agent_py);
    lima_sh(&format!(
        "mkdir -p \"$HOME/.local/share/exec/sandbox-agent\" \"$HOME/.config/systemd/user/execd.service.d\"\n\
         echo '{py_b64}' | base64 -d > \"$HOME/.local/share/exec/sandbox-agent/agent.py\"\n\
         chmod 0644 \"$HOME/.local/share/exec/sandbox-agent/agent.py\"\n\
         printf '[Service]\\nEnvironment=EXEC_SANDBOX_AGENT_SCRIPT=%s/.local/share/exec/sandbox-agent/agent.py\\n' \"$HOME\" > \"$HOME/.config/systemd/user/execd.service.d/sandbox-agent.conf\"\n\
         mkdir -p \"$HOME/exec/projects/{repo_slug}/src\"\n\
         cd \"$HOME/exec/projects/{repo_slug}\"\n\
         git init -b main\n\
         git config user.email 'vm@exec.test' && git config user.name 'VM Runner'\n\
         printf 'export const GATEWAY = \"ssh-stdio\";\\n' > src/gateway.ts\n\
         printf 'export const SANDBOX = \"podman-rootless\";\\n' > src/sandbox.ts\n\
         printf '# SSH Sandbox Suite\\n' > README.md\n\
         git add . && git commit -m 'seed sandbox repo'\n\
         systemctl --user daemon-reload && systemctl --user restart execd.service\n\
         sleep 1"
    ));
}

pub fn wait_for_exported_run(
    client: &DaemonClient,
    loop_id: &str,
    run_id_filter: Option<&str>,
    timeout_secs: u64,
) -> Value {
    let deadline = Instant::now() + Duration::from_secs(timeout_secs);
    while Instant::now() < deadline {
        let rid_opt = match run_id_filter {
            Some(id) => Some(id.to_owned()),
            None => client
                .call("loop_get", json!({ "loop_id": loop_id }), "lrp", 10_000)
                .unwrap()["runs"]["items"]
                .as_array()
                .and_then(|a| a.first())
                .and_then(|r| r["id"].as_str().map(str::to_owned)),
        };
        if let Some(rid) = rid_opt {
            let det = client
                .call(
                    "loop_run_get",
                    json!({ "loop_id": loop_id, "run_id": rid }),
                    "lrg",
                    10_000,
                )
                .unwrap();
            if matches!(
                det["run"]["verdict"].as_str(),
                Some("continue" | "achieved")
            ) && det["run"]["outcome"].as_str() == Some("succeeded")
                && det["run"]["sandboxExportState"].as_str() == Some("exported")
            {
                return det;
            }
        }
        std::thread::sleep(Duration::from_millis(500));
    }
    panic!("timed out waiting for achieved + exported sandbox run for {loop_id}");
}
