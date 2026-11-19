//! Per-launch MCP descriptors for managed sessions resumed in their vendor terminal.
use super::*;
use serde_json::json;

pub(super) fn configure(
    launch: PtyLaunch,
    harness: &str,
    workspace: &Path,
    stub: &Path,
) -> Result<PtyLaunch, ServiceError> {
    configure_with_runtime(
        launch,
        harness,
        workspace,
        stub,
        crate::harness_host::bridge::resolve_core_root,
        std::env::var_os("EXEC_HARNESS_NODE_BINARY").is_some(),
    )
}

pub(super) fn configure_with_runtime<F>(
    mut launch: PtyLaunch,
    harness: &str,
    workspace: &Path,
    stub: &Path,
    resolve_root: F,
    has_bundled_node: bool,
) -> Result<PtyLaunch, ServiceError>
where
    F: FnOnce() -> Result<PathBuf, String>,
{
    let PtyLaunch::Agent {
        program,
        args,
        extra_env,
        ..
    } = &mut launch
    else {
        return Ok(launch);
    };
    let name = format!("exec-native-{}", uuid::Uuid::new_v4().simple());
    if let Some(directory) = stub.parent() {
        let inherited = login_environment().child_path();
        let path = std::env::join_paths(
            std::iter::once(directory.to_path_buf()).chain(std::env::split_paths(&inherited)),
        )
        .map_err(|_| super::user_mcp::unavailable())?;
        extra_env.push(("PATH".into(), path.to_string_lossy().into_owned()));
    }
    let socket = std::env::var("EXEC_MCP_SOCKET").ok();
    if let Some(socket) = &socket {
        extra_env.push(("EXEC_MCP_SOCKET".into(), socket.clone()));
    }
    match harness {
        "antigravity" | "antigravity_cli" | "kimi_code" | "grok_build" => {
            super::legacy_native_mcp::prepare(workspace, harness, stub)
                .map_err(|_| super::user_mcp::unavailable())?;
            if harness == "grok_build" && !args.iter().any(|arg| arg == "--no-leader") {
                args.insert(0, "--no-leader".into());
            }
        }
        "droid" => super::browser_mcp_config::write_droid_config(workspace)
            .map_err(|_| pty_error("terminal_tools_unavailable", "Exec tools could not be configured for Droid. Check .factory/mcp.json, then open a new terminal.", false))?,
        "cursor" => super::browser_mcp_config::write_native_cursor_config(workspace)
            .map_err(|_| pty_error("terminal_tools_unavailable", "Exec tools could not be configured for Cursor. Check .cursor/mcp.json, then open a new terminal.", false))?,
        #[cfg(unix)]
        "hermes" => {
            let home = super::hermes_mcp::prepare(program, stub, socket.as_deref())
                .map_err(|_| super::user_mcp::unavailable())?;
            extra_env.push(("HERMES_HOME".into(), home.to_string_lossy().into_owned()));
        }
        "copilot" => {
            args.extend(["--additional-mcp-config".into(),json!({"mcpServers":{name:{"type":"local","command":stub,"args":[],"env":socket.as_ref().map(|path|json!({"EXEC_MCP_SOCKET":path})).unwrap_or(json!({})),"tools":["*"]}}}).to_string()]);
        }
        "omp" => super::browser_mcp_config::write_omp_config(workspace)
            .map_err(|_| super::user_mcp::unavailable())?,
        "muse_code" => {
            let config = json!({"command":stub,"args":[],"env":socket.as_ref().map(|path|json!({"EXEC_MCP_SOCKET":path})).unwrap_or(json!({}))});
            // Muse accepts one server setting after its resume subcommand.
            args.extend(["--config".into(), format!("mcpServers.{name}={config}")]);
        }
        "opencode" => {
            let login = login_environment();
            let disabled = login.child_variables().find(|(key,_)| *key == "OPENCODE_DISABLE_PROJECT_CONFIG").map(|(_,value)| value.to_owned()).or_else(|| std::env::var("OPENCODE_DISABLE_PROJECT_CONFIG").ok());
            super::opencode_mcp::prepare(workspace, stub, disabled.as_deref())
                .map_err(|message| pty_error("terminal_tools_unavailable", &message, false))?;
        }
        "codex" => {
            let key = format!("mcp_servers.{name}");
            args.splice(
                0..0,
                [
                    "--config".into(),
                    format!("{key}.command={}", json!(stub)),
                    "--config".into(),
                    format!("{key}.args=[]"),
                    "--config".into(),
                    format!("{key}.env_vars=[\"EXEC_MCP_SOCKET\"]"),
                ],
            );
        }
        "claude_code" => {
            args.splice(0..0, ["--mcp-config".into(), json!({"mcpServers":{name:{"type":"stdio","command":stub,"args":[],"env":socket.as_ref().map(|path|json!({"EXEC_MCP_SOCKET":path})).unwrap_or(json!({}))}}}).to_string()]);
        }
        "pi" => {
            let root = resolve_root().map_err(|_| super::user_mcp::unavailable())?;
            let bundled = root.join("dist/harness-host/packs/pi/mcp/extension.js");
            let source = root.join("src/harness-host/packs/pi/mcp/extension.ts");
            let extension = if has_bundled_node || !source.is_file() {
                bundled
            } else {
                source
            };
            if !extension.is_file() {
                return Err(super::user_mcp::unavailable());
            }
            args.extend([
                "--extension".into(),
                extension.to_string_lossy().into_owned(),
            ]);
            extra_env.extend([
                ("EXEC_PI_NATIVE_MCP".into(), "1".into()),
                (
                    "EXEC_MCP_COMMAND".into(),
                    stub.to_string_lossy().into_owned(),
                ),
                (
                    "EXEC_WORKSPACE_PATH".into(),
                    workspace.to_string_lossy().into_owned(),
                ),
            ]);
        }
        "mistral_vibe" => {
            let login = login_environment();
            let existing = login
                .child_variables()
                .find(|(key, _)| *key == "VIBE_MCP_SERVERS")
                .map(|(_, value)| value.to_owned())
                .or_else(|| std::env::var("VIBE_MCP_SERVERS").ok());
            let config = super::vibe_mcp::environment(stub, existing.as_deref())
                .map_err(|_| super::user_mcp::unavailable())?;
            extra_env.push(("VIBE_MCP_SERVERS".into(), config));
        }
        "prime_agent" => {} // Its filtered descriptor and private daemon are attached at admission.
        _ => return Err(pty_error("terminal_tools_unavailable", "Exec tools are not configured for this terminal agent.", false)),
    }
    Ok(launch)
}

#[cfg(test)]
#[path = "native_mcp_launch_tests.rs"]
mod tests;
