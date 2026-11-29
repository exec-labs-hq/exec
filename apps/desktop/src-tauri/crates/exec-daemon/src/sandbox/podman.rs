//! Rootless Podman container launch, discrete argument construction, `Drop` cleanup, and boot sweep.

use std::path::PathBuf;
use std::process::Command;
use std::time::Duration;

use exec_domain::common::bounded_command::run_bounded;

use super::proxy::CONTAINER_INFERENCE_PORT;
use crate::sandbox::preflight::{SandboxError, VerifiedSandboxImage};

#[path = "podman_probe.rs"]
mod readiness;

const PODMAN_START_TIMEOUT: Duration = Duration::from_secs(30);
const PODMAN_RM_TIMEOUT: Duration = Duration::from_secs(15);

#[derive(Debug, Clone)]
pub struct PodmanRunSpec<'a> {
    pub run_id: String,
    pub image: &'a VerifiedSandboxImage,
    pub scratch_workspace: PathBuf,
    pub workspace_read_only: bool,
    pub mcp_socket_path: PathBuf,
    pub inference_socket_path: PathBuf,
    pub claude_base_url: String,
    pub openai_base_url: String,
    pub sandbox_token: String,
}

pub fn container_name(run_id: &str) -> String {
    let sanitized: String = run_id
        .chars()
        .take(48)
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '_' | '-') {
                c
            } else {
                '-'
            }
        })
        .collect();
    format!("exec-sbx-{sanitized}")
}
pub fn build_podman_run_args(spec: &PodmanRunSpec<'_>) -> Vec<String> {
    let name = container_name(&spec.run_id);
    let mode = if spec.workspace_read_only { "ro" } else { "rw" };
    let ws_mount = format!("{}:/workspace:{mode}", spec.scratch_workspace.display());
    let mcp_mount = format!("{}:/run/exec/mcp.sock:ro", spec.mcp_socket_path.display());
    let inference_mount = format!(
        "{}:/run/exec/inference.sock:ro",
        spec.inference_socket_path.display()
    );
    let inference_port = format!("EXEC_SANDBOX_INFERENCE_PORT={CONTAINER_INFERENCE_PORT}");
    let base = [
        "run",
        "--rm",
        "--detach",
        "--pull=never",
        "--name",
        &name,
        "--userns=keep-id",
        "--security-opt=no-new-privileges",
        "--cap-drop=ALL",
        "--memory=4g",
        "--cpus=2",
        "--pids-limit=512",
        "--read-only",
        "--tmpfs",
        "/tmp:rw,noexec,nosuid,size=512m",
        "--tmpfs",
        "/home/sandbox:rw,nosuid,size=128m",
        "--network=slirp4netns:allow_host_loopback=false,cidr=10.0.2.0/24",
        "--http-proxy=false",
        "-v",
        &ws_mount,
        "-v",
        &mcp_mount,
        "-v",
        &inference_mount,
        "--env",
        &inference_port,
        "-w",
        "/workspace",
    ];
    let mut args: Vec<String> = base.into_iter().map(str::to_owned).collect();
    if let Some(mcp_bin) = resolve_exec_mcp_binary() {
        args.extend([
            "-v".into(),
            format!("{}:/usr/local/bin/exec-mcp:ro", mcp_bin.display()),
        ]);
    }
    if let Some(agent_script) = resolve_controlled_agent_script() {
        args.extend([
            "-v".into(),
            format!("{}:/run/exec/sandbox-agent.py:ro", agent_script.display()),
        ]);
    }
    let (cb, ob, tok) = (
        &spec.claude_base_url,
        &spec.openai_base_url,
        &spec.sandbox_token,
    );
    for (k, v) in [
        ("HOME", "/home/sandbox"),
        ("EXEC_HARNESS_CLAUDE_BASE_URL", cb.as_str()),
        ("EXEC_HARNESS_CLAUDE_API_KEY", tok.as_str()),
        ("EXEC_HARNESS_OPENAI_BASE_URL", ob.as_str()),
        ("EXEC_HARNESS_OPENAI_API_KEY", tok.as_str()),
        ("ANTHROPIC_BASE_URL", cb.as_str()),
        ("ANTHROPIC_API_KEY", tok.as_str()),
        ("OPENAI_BASE_URL", ob.as_str()),
        ("OPENAI_API_KEY", tok.as_str()),
        ("EXEC_MCP_SOCKET", "/run/exec/mcp.sock"),
    ] {
        args.extend(["--env".into(), format!("{k}={v}")]);
    }
    args.extend([
        spec.image.id().to_owned(),
        "/usr/bin/python3".into(),
        "-I".into(),
        "-c".into(),
        include_str!("inference_forwarder.py").into(),
    ]);
    args
}

pub fn build_podman_exec_args(
    container_id: &str,
    harness_id: &str,
    model_id: Option<&str>,
    effort: Option<&str>,
    mcp_token: Option<&str>,
    prompt: &str,
) -> Vec<String> {
    let mut args = vec!["exec".into(), "-w".into(), "/workspace".into()];
    if let Some(tok) = mcp_token {
        args.extend(["--env".into(), format!("EXEC_MCP_TOKEN={tok}")]);
    }
    if let Some(eff) = effort {
        args.extend(["--env".into(), format!("EXEC_HARNESS_EFFORT={eff}")]);
    }
    args.push(container_id.to_owned());
    if resolve_controlled_agent_script().is_some() {
        args.extend([
            "python3".into(),
            "/run/exec/sandbox-agent.py".into(),
            prompt.to_owned(),
        ]);
        return args;
    }
    let (bin, head): (&str, &[&str]) = match harness_id {
        "claude_code" => (
            "claude",
            &[
                "-p",
                prompt,
                "--mcp-config",
                "/workspace/.mcp.json",
                "--dangerously-skip-permissions",
            ],
        ),
        "pi" => ("pi", &["-p", prompt]),
        "opencode" => ("opencode", &["run", prompt]),
        _ => ("codex", &["exec", "--full-auto"]),
    };
    args.push(bin.into());
    args.extend(head.iter().map(|s| (*s).to_owned()));
    if let Some(m) = model_id {
        args.extend(["--model".into(), m.to_owned()]);
    }
    if bin == "codex" {
        args.push(prompt.to_owned());
    }
    args
}

fn resolve_exec_mcp_binary() -> Option<PathBuf> {
    std::env::var_os("EXEC_MCP_BIN")
        .map(PathBuf::from)
        .filter(|p| p.is_file())
        .or_else(|| {
            std::env::current_exe()
                .ok()
                .and_then(|e| e.parent().map(|d| d.join("exec-mcp")))
                .filter(|p| p.is_file())
        })
}

fn resolve_controlled_agent_script() -> Option<PathBuf> {
    #[cfg(target_os = "linux")]
    {
        std::env::var_os("EXEC_SANDBOX_AGENT_SCRIPT")
            .map(PathBuf::from)
            .filter(|p| p.is_file())
    }
    #[cfg(not(target_os = "linux"))]
    {
        None
    }
}

pub struct PodmanContainer {
    container_id: String,
    removed: bool,
}

impl PodmanContainer {
    pub fn start(spec: &PodmanRunSpec<'_>) -> Result<Self, SandboxError> {
        let args = build_podman_run_args(spec);
        let mut cmd = Command::new("podman");
        cmd.args(&args);
        let out = run_bounded(cmd, PODMAN_START_TIMEOUT, 64 * 1024)
            .map_err(|_| SandboxError::unavailable("failed to launch podman run"))?;
        if !out.is_success() {
            return Err(SandboxError::Execution(
                "podman run failed to start sandbox container".into(),
            ));
        }
        let cid = String::from_utf8_lossy(&out.stdout)
            .lines()
            .next()
            .unwrap_or("")
            .trim()
            .to_owned();
        if cid.is_empty() {
            return Err(SandboxError::Execution(
                "podman run returned empty container id".into(),
            ));
        }
        let container = Self {
            container_id: cid,
            removed: false,
        };
        readiness::verify(container.container_id())?;
        Ok(container)
    }

    pub fn container_id(&self) -> &str {
        &self.container_id
    }

    pub(super) fn exec_command(
        &self,
        harness_id: &str,
        model_id: Option<&str>,
        effort: Option<&str>,
        mcp_token: Option<&str>,
        prompt: &str,
    ) -> Command {
        let mut command = Command::new("podman");
        command.args(build_podman_exec_args(
            &self.container_id,
            harness_id,
            model_id,
            effort,
            mcp_token,
            prompt,
        ));
        command
    }

    pub fn teardown(&mut self) -> bool {
        if !self.removed {
            self.removed = remove_container(&self.container_id);
        }
        self.removed
    }
}

pub(super) fn remove_container(container_id: &str) -> bool {
    let mut command = Command::new("podman");
    command.args(["rm", "-f", "--ignore", "-t", "0", container_id]);
    run_bounded(command, PODMAN_RM_TIMEOUT, 16 * 1024).is_ok_and(|output| output.is_success())
}

impl Drop for PodmanContainer {
    fn drop(&mut self) {
        self.teardown();
    }
}

pub use super::podman_sweep::sweep_stale_containers;
