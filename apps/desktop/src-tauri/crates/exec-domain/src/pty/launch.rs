//! Platform shell selection and safe command construction.

use super::*;
use crate::terminal_agents::MANAGED_TERMINAL_PREFIX;

/// Return the best available interactive shell for the current platform.
fn preferred_shell() -> String {
    #[cfg(target_os = "windows")]
    {
        for candidate in ["pwsh", "powershell", "cmd"] {
            if which_exists(candidate) {
                return candidate.into();
            }
        }
        std::env::var("COMSPEC").unwrap_or_else(|_| "cmd.exe".into())
    }
    #[cfg(not(target_os = "windows"))]
    {
        std::env::var("SHELL")
            .ok()
            .filter(|shell| shell_is_usable(shell))
            .unwrap_or_else(|| "/bin/sh".into())
    }
}

#[cfg(not(target_os = "windows"))]
pub(crate) fn shell_is_usable(shell: &str) -> bool {
    let path = Path::new(shell);
    path.is_absolute() && path.is_file()
}

/// Best-effort PATH probe without adding another dependency.
#[cfg(target_os = "windows")]
fn which_exists(name: &str) -> bool {
    let extensions: Vec<String> = std::env::var_os("PATHEXT")
        .map(|value| {
            value
                .to_string_lossy()
                .split(';')
                .filter(|item| !item.is_empty())
                .map(|item| item.trim_start_matches('.').to_ascii_lowercase())
                .collect()
        })
        .unwrap_or_else(|| vec!["exe".into(), "cmd".into(), "bat".into()]);

    std::env::var_os("PATH")
        .map(|paths| {
            std::env::split_paths(&paths).any(|dir| {
                if dir.join(name).is_file() {
                    return true;
                }
                extensions
                    .iter()
                    .any(|ext| dir.join(format!("{name}.{ext}")).is_file())
            })
        })
        .unwrap_or(false)
}

/// What a PTY should run once its thread and directory have been validated.
pub enum PtyLaunch {
    /// The person's login shell, which sources their profile itself.
    Shell,
    /// A vendor CLI resolved by `terminal_agents`, spawned directly.
    Agent {
        program: PathBuf,
        args: Vec<String>,
        extra_env: Vec<(String, String)>,
        tool_grant: Option<Box<TerminalToolGrant>>,
        trusted_harness: Option<String>,
        native_mcp_configured: bool,
        register_exec_mcp: bool,
        home_root: Option<PathBuf>,
        mcp_stub: Option<PathBuf>,
    },
}

impl PtyLaunch {
    /// A previously validated, direct-execution command. Program and arguments
    /// are distinct values, never a shell fragment.
    pub fn agent(program: PathBuf, args: Vec<String>) -> Self {
        Self::Agent {
            program,
            args,
            extra_env: Vec::new(),
            tool_grant: None,
            trusted_harness: None,
            native_mcp_configured: false,
            register_exec_mcp: true,
            home_root: None,
            mcp_stub: None,
        }
    }

    pub fn with_home_root(mut self, home: PathBuf) -> Self {
        if let Self::Agent { home_root, .. } = &mut self {
            *home_root = Some(home);
        }
        self
    }

    pub(super) fn set_default_home_root(&mut self, default_home: PathBuf) {
        if let Self::Agent { home_root, .. } = self {
            home_root.get_or_insert(default_home);
        }
    }

    pub(super) fn with_mcp_stub(mut self, stub: PathBuf) -> Self {
        if let Self::Agent { mcp_stub, .. } = &mut self {
            *mcp_stub = Some(stub);
        }
        self
    }

    pub(super) fn with_tool_grant(
        mut self,
        token: Option<String>,
        grant: TerminalToolGrant,
    ) -> Self {
        if let Self::Agent {
            extra_env,
            tool_grant,
            trusted_harness,
            native_mcp_configured,
            ..
        } = &mut self
        {
            *trusted_harness = Some(grant.harness_id().to_owned());
            *native_mcp_configured = true;
            #[cfg(unix)]
            if let Some(socket) = grant.prime_socket() {
                extra_env.push((
                    "PRIME_AGENT_DAEMON_SOCKET".into(),
                    socket.to_string_lossy().into_owned(),
                ));
            }
            if let Some(token) = token {
                extra_env.push(("EXEC_MCP_TOKEN".into(), token));
            }
            *tool_grant = Some(Box::new(grant));
        }
        self
    }

    pub(super) fn take_tool_grant(&mut self) -> Option<TerminalToolGrant> {
        match self {
            Self::Agent { tool_grant, .. } => tool_grant.take().map(|grant| *grant),
            Self::Shell => None,
        }
    }

    /// Attach per-worker capability and port-offset environment variables.
    pub fn with_worker_env(mut self, mcp_token: Option<String>, port_offset: Option<u16>) -> Self {
        if let Self::Agent { extra_env, .. } = &mut self {
            if let Some(token) = mcp_token.filter(|s| !s.is_empty()) {
                extra_env.push(("EXEC_MCP_TOKEN".into(), token));
            }
            if let Some(offset) = port_offset {
                extra_env.push(("EXEC_WORKER_PORT_OFFSET".into(), offset.to_string()));
            }
        }
        self
    }

    /// Apply workspace registration policy after validating the owned worktree.
    /// Managed terminal launches skip Exec MCP, including legacy registration.
    /// Curated Antigravity still needs an explicit workspace even with cwd set.
    pub(crate) fn with_workspace_registration(mut self, agent_id: &str, cwd: &Path) -> Self {
        if let Self::Agent {
            args,
            trusted_harness,
            register_exec_mcp,
            ..
        } = &mut self
        {
            if let Some(managed) = agent_id.strip_prefix(MANAGED_TERMINAL_PREFIX) {
                if let Some(vendor) = super::browser_mcp::managed_vendor_mcp_harness(managed) {
                    *register_exec_mcp = true;
                    *trusted_harness = Some(vendor.to_owned());
                } else {
                    *register_exec_mcp = false;
                }
            } else {
                *register_exec_mcp = true;
                if let Some(curated) = agent_id.strip_prefix("terminal:curated:") {
                    *trusted_harness = Some(curated.to_owned());
                }
            }
            if agent_id == "terminal:curated:antigravity" {
                args.splice(
                    0..0,
                    ["--add-dir".into(), cwd.to_string_lossy().into_owned()],
                );
            }
        }
        self
    }

    /// A worker that may change files should not stop at a menu for each edit nobody is watching.
    /// Antigravity asks before every file write unless its mode is `accept-edits`, which approves
    /// file edits and still asks before running commands. Only a worker that may mutate gets it,
    /// and only this launch: the person's own Antigravity sessions are left as they set them.
    pub(crate) fn with_edit_approval(mut self, agent_id: &str, mutating: bool) -> Self {
        if mutating && agent_id == "terminal:curated:antigravity" {
            if let Self::Agent { args, .. } = &mut self {
                args.splice(0..0, ["--mode".into(), "accept-edits".into()]);
            }
        }
        self
    }

    /// Session overlay contains credential references only; values stay in this child's environment.
    pub(super) fn with_user_mcp(mut self, overlay: super::user_mcp::Overlay) -> Self {
        if let Self::Agent {
            args, extra_env, ..
        } = &mut self
        {
            args.extend(["--additional-mcp-config".into(), overlay.config]);
            extra_env.extend(overlay.env);
        }
        self
    }

    /// Build the command line. Program plus literal argv, never a shell string.
    pub(crate) fn into_command(self, cwd: PathBuf) -> Result<CommandBuilder, ServiceError> {
        let mut cmd = match self {
            Self::Shell => CommandBuilder::new(preferred_shell()),
            Self::Agent {
                program,
                args,
                extra_env,
                trusted_harness,
                native_mcp_configured,
                register_exec_mcp,
                home_root,
                mcp_stub,
                ..
            } => {
                let mut cmd = CommandBuilder::new(&program);
                for arg in args {
                    cmd.arg(arg);
                }
                let environment = login_environment();
                for (name, value) in environment.child_variables() {
                    cmd.env(name, value);
                }
                let child_path = environment.child_path();
                match super::browser_mcp::TerminalMcp::prepare(
                    &program,
                    &cwd,
                    trusted_harness.as_deref(),
                    native_mcp_configured,
                    register_exec_mcp,
                    home_root.as_deref(),
                    mcp_stub.as_deref(),
                ) {
                    Some(exec_mcp) => exec_mcp.apply(&mut cmd, child_path),
                    None => cmd.env("PATH", child_path),
                }
                // A login profile or the daemon's own launcher is never tool authority.
                // Explicit worker/Prime proof, when admitted, is applied below.
                cmd.env_remove("EXEC_MCP_TOKEN");
                cmd.env_remove("EXEC_MCP_CANVAS_ONLY");
                cmd.env_remove("EXEC_PI_MCP_FD");
                cmd.env_remove("EXEC_PI_NATIVE_MCP");
                for (name, value) in extra_env {
                    cmd.env(name, value);
                }
                cmd
            }
        };
        cmd.cwd(cwd);
        #[cfg(not(target_os = "windows"))]
        {
            cmd.env("TERM", "xterm-256color");
            cmd.env("COLORTERM", "truecolor");
            cmd.env("PROMPT_EOL_MARK", "");
        }
        Ok(cmd)
    }

    pub(crate) fn spawn_failure(&self) -> ServiceError {
        match self {
            Self::Shell => pty_error(
                "terminal_shell_failed",
                "The shell could not be started. Check your shell configuration and try again.",
                true,
            ),
            Self::Agent { .. } => pty_error(
                "terminal_agent_failed",
                "This agent could not be started.",
                true,
            ),
        }
    }
}
