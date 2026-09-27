//! Registering Exec's MCP server in command-line agents' own configuration.
//!
//! Agents Exec drives through the harness host receive the server with each
//! launch. Command-line agents read only their own configuration, so each gets
//! one entry, written once per execd process and never removed:
//!
//! ```text
//!   exec ─▶ <install>/exec-mcp      stdio; a path only, no port, no secret
//! ```
//!
//! A fixed path cannot go stale when Exec restarts or crashes, which is what
//! broke the `exec-browser` entry this replaces (an http URL with a random
//! port and a bearer token). Registering also removes that legacy entry.

use std::collections::HashSet;
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Mutex, OnceLock};
use std::thread;
use std::time::Duration;

use crate::common::bounded_command::run_bounded;
use crate::common::login_env::{resolve_program_in, static_path_set};

/// The server name every agent sees.
pub const SERVER_NAME: &str = "exec";
/// Where the Exec app tells execd the stub is installed.
pub const COMMAND_ENV: &str = "EXEC_MCP_COMMAND";
const LEGACY_NAME: &str = "exec-browser";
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
    Droid,
}

impl Cli {
    pub const ALL: [Cli; 6] = [
        Cli::Copilot,
        Cli::Qwen,
        Cli::Grok,
        Cli::CommandCode,
        Cli::Antigravity,
        Cli::Droid,
    ];

    pub fn programs(self) -> &'static [&'static str] {
        match self {
            Cli::Copilot => &["copilot"],
            Cli::Qwen => &["qwen"],
            Cli::Grok => &["grok"],
            Cli::CommandCode => &["command-code"],
            Cli::Antigravity => &["agy", "antigravity"],
            Cli::Droid => &["droid"],
        }
    }

    /// Arguments that add `exec` in the user's own (global) configuration.
    fn add(self, stub: &str) -> Vec<String> {
        let args: Vec<&str> = match self {
            Cli::Copilot => vec!["mcp", "add", SERVER_NAME, "--", stub],
            Cli::Qwen | Cli::Grok => vec!["mcp", "add", "-s", "user", SERVER_NAME, stub],
            Cli::Antigravity | Cli::Droid => vec!["mcp", "add", SERVER_NAME, stub],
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

    /// Arguments that remove `name` from the user's own configuration. Some
    /// agents refuse to overwrite an entry, so `add` always follows a remove.
    fn remove(self, name: &str) -> Vec<String> {
        match self {
            Cli::Copilot | Cli::Antigravity | Cli::Droid => owned(&["mcp", "remove", name]),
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

/// Make sure `cli` (the binary at `program`) lists `exec` -> `stub`. Runs once
/// per execd process per agent; a concurrent caller waits for that one run.
pub fn ensure(cli: Cli, program: &Path, stub: &Path) {
    static DONE: [OnceLock<()>; Cli::ALL.len()] = [const { OnceLock::new() }; Cli::ALL.len()];
    let slot = Cli::ALL.iter().position(|each| *each == cli).unwrap_or(0);
    DONE[slot].get_or_init(|| {
        let stub = stub.to_string_lossy();
        if !cli.legacy_in_worktree() {
            run(program, &cli.remove(LEGACY_NAME), None);
        }
        run(program, &cli.remove(SERVER_NAME), None);
        if !run(program, &cli.add(&stub), None) {
            eprintln!("[execd] agent tools: could not register with {cli:?}");
        }
    });
}

/// Remove the legacy entry an older Exec may have left in `worktree` (once per
/// worktree per execd process). It held a bearer token inside the repository.
pub fn remove_legacy_from_worktree(cli: Cli, program: &Path, worktree: &Path) {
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
        let args = owned(&["mcp", "remove", "-s", "project", LEGACY_NAME]);
        run(program, &args, Some(worktree));
    }
}

/// Register with every supported agent installed on this machine, in the
/// background, so agents started later find `exec` already configured.
pub fn register_installed(stub: PathBuf) {
    let spawned = thread::Builder::new()
        .name("mcp-registration".to_owned())
        .spawn(move || {
            let directories = static_path_set();
            for cli in Cli::ALL {
                if let Some(program) = resolve_program_in(&directories, cli.programs()) {
                    ensure(cli, &program, &stub);
                }
            }
        });
    if let Err(error) = spawned {
        eprintln!("[execd] agent tools: registration did not start: {error}");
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

/// Run one configuration command, bounded. Many agents are Node scripts, so
/// the child gets the standard tool directories on PATH.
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

fn tool_path() -> Option<OsString> {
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
