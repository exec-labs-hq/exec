//! Safe discovery of Exec's MCP entry in command-line agents' configuration.
//!
//! Harness-host sessions receive their server per launch. Terminal agents may
//! receive a command-only entry only when a bounded, read-only CLI probe proves
//! absence. Existing and unrecognized configurations stay untouched, including
//! person-approved external connections. Managed workers supply session proof
//! separately; top-level agents require approval in Exec Settings.

mod install_policy;
pub mod least_privilege;
pub mod probe;

use std::collections::HashSet;
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Mutex, OnceLock};
use std::thread;
use std::time::Duration;

use crate::common::bounded_command::run_bounded;
use crate::common::login_env::{resolve_program_in, static_path_set};

pub use least_privilege::{
    allow_worker_tools, is_least_privilege_configured, prepare_least_privilege_memory_tools,
    MEMORY_TOOLS, WORKER_TOOLS,
};
pub use probe::{evaluate_antigravity_mcp_output, probe_antigravity_mcp_readiness, McpReadiness};

/// The server name every agent sees.
pub const SERVER_NAME: &str = "exec";
/// Where the Exec app tells execd the stub is installed.
pub const COMMAND_ENV: &str = "EXEC_MCP_COMMAND";
const TIMEOUT: Duration = Duration::from_secs(10);
const MAX_OUTPUT_BYTES: usize = 64 * 1024;

/// A command-line agent that keeps its own MCP configuration.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Cli {
    Copilot,
    Qwen,
    Grok,
    CommandCode,
    Antigravity,
}

impl Cli {
    pub const ALL: [Cli; 5] = [
        Cli::Copilot,
        Cli::Qwen,
        Cli::Grok,
        Cli::CommandCode,
        Cli::Antigravity,
    ];

    pub fn programs(self) -> &'static [&'static str] {
        match self {
            Cli::Copilot => &["copilot"],
            Cli::Qwen => &["qwen"],
            Cli::Grok => &["grok"],
            Cli::CommandCode => &["command-code"],
            Cli::Antigravity => &["agy", "antigravity"],
        }
    }

    /// Arguments that add `exec` in the user's own (global) configuration.
    fn add(self, stub: &str) -> Vec<String> {
        let args: Vec<&str> = match self {
            Cli::Copilot => vec!["mcp", "add", SERVER_NAME, "--", stub],
            Cli::Qwen | Cli::Grok => vec!["mcp", "add", "-s", "user", SERVER_NAME, stub],
            Cli::Antigravity => vec!["mcp", "add", SERVER_NAME, stub],
            Cli::CommandCode => {
                let json = serde_json::json!({ "type": "stdio", "command": stub, "args": [] });
                return owned(&["mcp", "add-json", "-s", "user", SERVER_NAME])
                    .into_iter()
                    .chain([json.to_string()])
                    .collect();
            }
        };
        owned(&args)
    }

    /// Arguments that remove `name` from the user's own configuration.
    #[cfg(test)]
    fn remove(self, name: &str) -> Vec<String> {
        match self {
            Cli::Copilot | Cli::Antigravity => owned(&["mcp", "remove", name]),
            Cli::Qwen | Cli::Grok | Cli::CommandCode => {
                owned(&["mcp", "remove", "-s", "user", name])
            }
        }
    }

    /// Agents whose legacy entry was written into the worktree, with its token.
    fn legacy_in_worktree(self) -> bool {
        matches!(self, Cli::Qwen | Cli::Grok | Cli::CommandCode)
    }
}

/// Add a command-only entry only after proving that no existing entry can be overwritten.
pub fn ensure(cli: Cli, program: &Path, stub: &Path) {
    static DONE: [OnceLock<()>; Cli::ALL.len()] = [const { OnceLock::new() }; Cli::ALL.len()];
    let slot = Cli::ALL.iter().position(|each| *each == cli).unwrap_or(0);
    DONE[slot].get_or_init(|| {
        let stub = stub.to_string_lossy();
        let mut command=Command::new(program);
        command.args(["mcp","list"]);
        if let Some(path)=tool_path() {command.env("PATH",path);}
        let absent=run_bounded(command,TIMEOUT,MAX_OUTPUT_BYTES).ok()
            .filter(|output|output.is_success() && !output.truncated)
            .is_some_and(|output|install_policy::classify(
                &String::from_utf8_lossy(&output.stdout),&String::from_utf8_lossy(&output.stderr))==install_policy::InstallPolicy::Absent);
        if absent {
            if !run(program,&cli.add(&stub),None) {
                eprintln!("[execd] agent tools: configure the connection in Exec Settings for {cli:?}");
            }
        } else {
            eprintln!("[execd] agent tools: existing or unknown configuration preserved for {cli:?}; setup is available in Exec Settings");
        }
    });
}

/// Preserve legacy-named entries until the person reviews their ownership in Settings.
pub fn preserve_legacy_from_worktree(cli: Cli, _program: &Path, worktree: &Path) {
    static CLEANED: Mutex<Option<HashSet<(Cli, PathBuf)>>> = Mutex::new(None);
    if !cli.legacy_in_worktree() {
        return;
    }
    let first_time = CLEANED
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .get_or_insert_with(HashSet::new)
        .insert((cli, worktree.to_path_buf()));
    if first_time {
        eprintln!("[execd] agent tools: project configuration preserved for {cli:?}; review legacy entries in Exec Settings");
    }
}

/// Register with every supported agent installed on this machine in background.
pub fn register_installed(stub: PathBuf) {
    let spawned = thread::Builder::new()
        .name("mcp-registration".to_owned())
        .spawn(move || {
            let directories = static_path_set();
            for cli in Cli::ALL {
                if let Some(program) = resolve_program_in(&directories, cli.programs()) {
                    ensure(cli, &program, &stub);
                    allow_worker_tools_for(cli);
                }
            }
        });
    if let Err(error) = spawned {
        eprintln!("[execd] agent tools: registration did not start: {error}");
    }
}

/// Lets `cli` call the tools an Exec worker reports through without stopping at a permission menu.
/// Only Antigravity asks, and only when its settings file exists: a person who never ran it has
/// nothing to change.
fn allow_worker_tools_for(cli: Cli) {
    if cli != Cli::Antigravity {
        return;
    }
    let Some(home) = std::env::var_os("HOME").map(PathBuf::from) else {
        return;
    };
    if let Err(error) = allow_worker_tools(cli, &home) {
        eprintln!("[execd] agent tools: could not allow worker tools in {cli:?}: {error}");
    }
}

/// The installed stub named by `EXEC_MCP_COMMAND`, if it is a usable program.
pub fn stub_from_environment() -> Option<PathBuf> {
    let path = PathBuf::from(std::env::var_os(COMMAND_ENV)?);
    (path.is_absolute() && is_executable(&path)).then_some(path)
}

fn is_executable(path: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    std::fs::metadata(path)
        .is_ok_and(|metadata| metadata.is_file() && metadata.permissions().mode() & 0o111 != 0)
}

fn run(program: &Path, args: &[String], directory: Option<&Path>) -> bool {
    let mut command = Command::new(program);
    command.args(args);
    if let Some(directory) = directory {
        command.current_dir(directory);
    }
    if let Some(path) = tool_path() {
        command.env("PATH", path);
    }
    run_bounded(command, TIMEOUT, MAX_OUTPUT_BYTES).is_ok_and(|output| output.is_success())
}

pub(crate) fn tool_path() -> Option<OsString> {
    let inherited = std::env::var_os("PATH").unwrap_or_default();
    let directories = static_path_set()
        .into_iter()
        .chain(std::env::split_paths(&inherited));
    std::env::join_paths(directories).ok()
}

fn owned(args: &[&str]) -> Vec<String> {
    args.iter().map(|arg| (*arg).to_owned()).collect()
}

#[cfg(test)]
mod tests {
    use super::Cli;

    #[test]
    fn every_agent_gets_a_command_only_stdio_entry() {
        for cli in Cli::ALL {
            let add = cli
                .add("/Applications/Exec.app/Contents/MacOS/exec-mcp")
                .join(" ");
            assert!(add.contains("exec-mcp"), "{cli:?}: {add}");
            assert!(
                !add.contains("http") && !add.contains("Bearer"),
                "{cli:?}: {add}"
            );
            assert!(
                !add.contains("project"),
                "{cli:?} registers user-wide: {add}"
            );
        }
    }

    #[test]
    fn the_command_code_entry_is_stdio_json() {
        let add = Cli::CommandCode.add("/x/exec-mcp");
        let json: serde_json::Value = serde_json::from_str(add.last().unwrap()).unwrap();
        assert_eq!(json["type"], "stdio");
        assert_eq!(json["command"], "/x/exec-mcp");
    }

    #[test]
    fn removal_targets_the_user_scope_where_scopes_exist() {
        assert_eq!(
            Cli::Qwen.remove("exec"),
            ["mcp", "remove", "-s", "user", "exec"]
        );
        assert_eq!(Cli::Copilot.remove("exec"), ["mcp", "remove", "exec"]);
    }
}

#[cfg(test)]
mod preservation_tests;
