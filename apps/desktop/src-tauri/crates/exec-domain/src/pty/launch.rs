//! Platform shell selection and safe command construction.

use super::*;
use crate::orchestration::delegation::WorkerDelegationEnvironment;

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
        delegation: Option<Box<WorkerDelegationEnvironment>>,
    },
}

impl PtyLaunch {
    /// A previously validated, direct-execution command. Program and arguments
    /// are distinct values, never a shell fragment.
    pub fn agent(program: PathBuf, args: Vec<String>) -> Self {
        Self::Agent {
            program,
            args,
            delegation: None,
        }
    }

    /// A supervised worker may receive only execd's fixed delegation values.
    pub fn agent_with_delegation(
        program: PathBuf,
        args: Vec<String>,
        delegation: WorkerDelegationEnvironment,
    ) -> Self {
        Self::Agent {
            program,
            args,
            delegation: Some(Box::new(delegation)),
        }
    }

    /// Curated Antigravity requires explicit workspace registration even when
    /// the process cwd is set. Call only after validating the owned worktree;
    /// custom executables never acquire vendor flags based on their filename.
    pub(crate) fn with_workspace_registration(mut self, agent_id: &str, cwd: &Path) -> Self {
        if agent_id == "terminal:curated:antigravity" {
            if let Self::Agent { args, .. } = &mut self {
                args.splice(
                    0..0,
                    ["--add-dir".into(), cwd.to_string_lossy().into_owned()],
                );
            }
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
                delegation,
            } => {
                let mut cmd = CommandBuilder::new(&program);
                for arg in args {
                    cmd.arg(arg);
                }
                let environment = login_environment();
                for (name, value) in environment.child_variables() {
                    cmd.env(name, value);
                }
                let mut child_path = environment.child_path();
                if let Some(delegation) = delegation {
                    cmd.env("EXEC_DELEGATION_CAP", delegation.capability);
                    cmd.env("EXEC_DAEMON_ENDPOINT", delegation.daemon_endpoint);
                    if let (Some(run_dir), Some(run_id), Some(worker_id), Some(generation)) = (
                        delegation.run_dir,
                        delegation.run_id,
                        delegation.worker_id,
                        delegation.generation,
                    ) {
                        cmd.env("EXEC_RUN_DIR", run_dir);
                        cmd.env("EXEC_RUN_ID", run_id);
                        cmd.env("EXEC_WORKER_ID", worker_id);
                        cmd.env("EXEC_WORKER_GENERATION", generation.to_string());
                    }
                    if let Some(directory) = delegation.planning_directory {
                        cmd.env("EXEC_PLANNING_DIR", directory);
                    }
                    if let Some(directory) = delegation.execctl_directory {
                        child_path = std::env::join_paths(
                            std::iter::once(PathBuf::from(directory))
                                .chain(std::env::split_paths(&child_path)),
                        )
                        .unwrap_or(child_path);
                    }
                }
                match super::browser_mcp::TerminalMcp::prepare(&program, &cwd) {
                    Some(exec_mcp) => exec_mcp.apply(&mut cmd, child_path),
                    None => cmd.env("PATH", child_path),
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
