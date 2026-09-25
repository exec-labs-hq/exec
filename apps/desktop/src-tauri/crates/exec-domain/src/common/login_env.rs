//! The environment the person's own terminal would give a program.
//!
//! ## Why this exists
//!
//! A GUI application launched from Finder, Dock, or a `.desktop` entry does not
//! inherit the interactive shell's environment. On macOS it typically gets
//! `/usr/bin:/bin:/usr/sbin:/sbin` and nothing else. Every coding CLI Exec can
//! launch as a Terminal agent is installed by Homebrew, npm, nvm, volta, pnpm,
//! bun, asdf, mise, or `pipx`, and none of those directories are on that list.
//!
//! Discovery failing is the *visible* half of the problem and the easy half. The
//! damaging half is invisible: a coding agent that Exec starts successfully will
//! shell out to `git`, `node`, `rg`, or `python` while doing its work. Handed a
//! truncated `PATH`, it launches fine, looks healthy, and then fails deep inside
//! a task with an error the person cannot connect to anything Exec did.
//!
//! A normal Exec terminal never has this problem, because it starts a *login*
//! shell that sources the person's profile. A direct `exec` does not. This
//! module recovers that environment once, so a terminal agent behaves exactly
//! like the same command typed into the terminal next to it.
//!
//! ## The security invariant
//!
//! > No renderer-supplied or user-supplied string is ever passed to a shell
//! > interpreter.
//!
//! That is the property that matters, and it holds here: [`CAPTURE_ARGS`] is a
//! compile-time constant with no interpolation of any kind. The stricter rule
//! "never spawn a shell" would also forbid this capture, and buying it would
//! cost every Terminal agent a broken environment. Note that Exec already
//! spawns the very same login shell for every ordinary terminal tab.
//!
//! ## Bounds
//!
//! A profile can hang, print megabytes of banner text, or export absurd values.
//! Capture is bounded in time, variable count, value size, and total output, and
//! degrades to a static fallback rather than blocking startup.
//!
//! ## Privacy
//!
//! The snapshot routinely contains API keys exported from a shell profile. It
//! lives in memory only. It is never persisted, never logged, never sent to the
//! renderer, and never included in diagnostics. Only the source and two counts
//! are observable.

use std::collections::{BTreeMap, HashSet};
use std::ffi::OsString;
use std::path::PathBuf;
use std::process::Command;
use std::sync::OnceLock;
use std::time::Duration;

use crate::common::bounded_command::run_bounded;

/// Constant. Never interpolated. See the security invariant above.
///
/// `-l` sources the login profile, which is where version managers put their
/// `PATH` edits. `env -0` is NUL-separated so a value containing a newline
/// cannot forge a record boundary.
const CAPTURE_ARGS: &[&str] = &["-l", "-c", "exec /usr/bin/env -0"];

const CAPTURE_TIMEOUT: Duration = Duration::from_secs(3);
const MAX_OUTPUT_BYTES: usize = 1024 * 1024;
const MAX_VARIABLES: usize = 512;
const MAX_VALUE_BYTES: usize = 32 * 1024;

/// Shell bookkeeping that is meaningless or actively wrong once exported into a
/// different process at a different time.
///
/// `PWD` and `OLDPWD` would name the capture shell's directory rather than the
/// repository the agent was launched in, which is the one thing a coding agent
/// must not be confused about.
const EXCLUDED_VARIABLES: &[&str] = &["_", "PWD", "OLDPWD", "SHLVL"];

/// Variables Exec sets itself on a PTY child, so a stale captured value must not
/// win. Terminal capabilities belong to the terminal we are about to allocate,
/// not to whatever the capture shell happened to be attached to.
const TERMINAL_OWNED_VARIABLES: &[&str] = &["TERM", "COLORTERM", "TERM_PROGRAM", "PROMPT_EOL_MARK"];

/// App-run credentials belong only to the explicitly verified child route.
/// They must not enter a login shell or its process-wide environment snapshot.
const BROWSER_MCP_VARIABLES: &[&str] = &[
    "EXEC_BROWSER_MCP_URL",
    "EXEC_BROWSER_MCP_TOKEN",
    "EXEC_BROWSER_MCP_BRIDGE_DIR",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LoginEnvSource {
    /// Captured from the person's login shell.
    Snapshot,
    /// The login shell was unavailable, hung, or unparseable.
    Fallback,
}

impl LoginEnvSource {
    /// Stable, non-sensitive token for diagnostics.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Snapshot => "snapshot",
            Self::Fallback => "fallback",
        }
    }
}

pub struct LoginEnvironment {
    variables: BTreeMap<String, String>,
    path_set: Vec<PathBuf>,
    source: LoginEnvSource,
}

impl LoginEnvironment {
    /// Environment pairs to apply to a child, excluding terminal-owned names.
    ///
    /// The caller applies its own `TERM` and `COLORTERM` afterwards.
    pub fn child_variables(&self) -> impl Iterator<Item = (&str, &str)> {
        self.variables
            .iter()
            .filter(|(name, _)| !TERMINAL_OWNED_VARIABLES.contains(&name.as_str()))
            .map(|(name, value)| (name.as_str(), value.as_str()))
    }

    /// The `PATH` a child should see: the resolved set, not the captured string.
    ///
    /// These can differ, because the set is deduplicated and extended with the
    /// static fallback directories. Handing the child the same set Exec searched
    /// keeps discovery and execution consistent: if Exec found the program, the
    /// program can find its own neighbours.
    pub fn child_path(&self) -> OsString {
        std::env::join_paths(&self.path_set)
            .unwrap_or_else(|_| std::env::var_os("PATH").unwrap_or_default())
    }

    /// First existing executable matching any candidate name.
    ///
    /// Candidate order is the descriptor's preference (a vendor's primary
    /// spelling first); directory order is the person's `PATH` preference.
    /// Directory order wins, matching what a shell would do.
    pub fn resolve_program(&self, candidates: &[&str]) -> Option<PathBuf> {
        resolve_program_in(&self.path_set, candidates)
    }

    /// Counts safe to log. Deliberately excludes every name and every value.
    pub fn diagnostic(&self) -> String {
        format!(
            "source={} variables={} path_entries={}",
            self.source.as_str(),
            self.variables.len(),
            self.path_set.len()
        )
    }
}

static LOGIN_ENVIRONMENT: OnceLock<LoginEnvironment> = OnceLock::new();

/// The process-wide snapshot, captured on first use.
///
/// **Blocking, and an explicit election to use a Terminal agent.**
///
/// The first call spawns the person's login shell, which executes their profile
/// and its side effects, and retains whatever that profile exports - including
/// API keys - in this process's memory for its lifetime. That is a real cost,
/// and it is only justified by an action that actually needs the environment.
///
/// So this has exactly three callers, all of them a person deciding to use a
/// Terminal agent: launching one, testing a draft, and the explicit background
/// refresh behind a Terminal agent surface. It is deliberately **not** called at
/// startup, and **not** called by catalog discovery. Use
/// [`login_environment_if_captured`] anywhere the answer is merely nice to have.
///
/// Call from a blocking worker. Never from the UI main thread, never from an
/// OS-owned callback. Later calls are a pointer read.
///
/// The snapshot is process-wide rather than per user account because it
/// describes the machine's login shell, which does not change when a different
/// Exec account signs in.
pub fn login_environment() -> &'static LoginEnvironment {
    LOGIN_ENVIRONMENT.get_or_init(capture)
}

/// The snapshot if it has already been captured, otherwise `None`.
///
/// Never captures, never spawns, never blocks. This is what discovery uses, so
/// that listing agents cannot start a shell: a menu opening is not a decision to
/// run anything.
///
/// Callers must treat `None` as "not known yet" rather than "nothing there", and
/// fall back to the static search paths. Discovery is therefore weaker before
/// the first capture and self-heals afterwards, when the background refresh
/// bumps the catalog revision and the surface repaints.
pub fn login_environment_if_captured() -> Option<&'static LoginEnvironment> {
    LOGIN_ENVIRONMENT.get()
}

/// The directories to search when no snapshot exists yet.
///
/// The process `PATH` plus the conventional tool locations. Pure filesystem
/// knowledge, no shell, safe to call from anywhere.
pub fn static_path_set() -> Vec<PathBuf> {
    build_path_set(None)
}

fn capture() -> LoginEnvironment {
    let environment = match capture_from_login_shell() {
        Some(variables) => {
            let path_set = build_path_set(variables.get("PATH").map(String::as_str));
            LoginEnvironment {
                variables,
                path_set,
                source: LoginEnvSource::Snapshot,
            }
        }
        None => LoginEnvironment {
            variables: BTreeMap::new(),
            path_set: build_path_set(None),
            source: LoginEnvSource::Fallback,
        },
    };
    // Counts and a source token only. Never a name, never a value: this map
    // routinely holds API keys exported from a shell profile.
    eprintln!("[login-env] captured: {}", environment.diagnostic());
    environment
}

/// Run the login shell and parse its environment, or give up quietly.
///
/// Every failure mode returns `None` and lets the caller fall back. None of them
/// is worth an error to the person: the fallback path set still resolves the
/// common install locations, and a snapshot failure is only ever a degradation.
fn capture_from_login_shell() -> Option<BTreeMap<String, String>> {
    // Windows has no login shell with this contract, and Terminal agents do not
    // ship there in this release.
    if cfg!(windows) {
        return None;
    }

    let shell = std::env::var("SHELL")
        .ok()
        .filter(|shell| !shell.trim().is_empty() && std::path::Path::new(shell).is_absolute())?;

    let mut command = Command::new(&shell);
    command.args(CAPTURE_ARGS);
    for name in BROWSER_MCP_VARIABLES {
        command.env_remove(name);
    }
    // Start somewhere that certainly exists. A profile that inspects `$PWD`
    // must not see a directory that was deleted since Exec launched.
    command.current_dir(std::path::Path::new("/"));

    let output = run_bounded(command, CAPTURE_TIMEOUT, MAX_OUTPUT_BYTES).ok()?;
    if !output.is_success() || output.truncated {
        eprintln!(
            "[login-env] capture unusable (timed_out={}, truncated={}); using fallback paths",
            output.timed_out, output.truncated
        );
        return None;
    }

    let variables = parse_env_records(&output.stdout);
    // A shell that produced no PATH did not really answer the question.
    if !variables.contains_key("PATH") {
        return None;
    }
    Some(variables)
}

/// Parse NUL-separated `KEY=VALUE` records, discarding anything malformed.
///
/// A login profile is free to print banners, warnings, or `set -x` traces to
/// stdout before `env` runs. Parsing per record and dropping the ones that are
/// not well formed means such noise costs a variable at worst, never a garbled
/// environment.
fn parse_env_records(bytes: &[u8]) -> BTreeMap<String, String> {
    let mut variables = BTreeMap::new();
    for record in bytes.split(|byte| *byte == 0) {
        if record.is_empty() || variables.len() >= MAX_VARIABLES {
            continue;
        }
        let Ok(record) = std::str::from_utf8(record) else {
            continue;
        };
        let Some((name, value)) = record.split_once('=') else {
            continue;
        };
        if !is_valid_variable_name(name) {
            continue;
        }
        if EXCLUDED_VARIABLES.contains(&name) || BROWSER_MCP_VARIABLES.contains(&name) {
            continue;
        }
        if value.len() > MAX_VALUE_BYTES {
            continue;
        }
        variables.insert(name.to_string(), value.to_string());
    }
    variables
}

/// POSIX-ish name check, which also rejects the leading garbage of a banner
/// line that happens to contain an `=`.
fn is_valid_variable_name(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with(|character: char| character.is_ascii_digit())
        && name
            .chars()
            .all(|character| character.is_ascii_alphanumeric() || character == '_')
}

/// Merge the captured `PATH` with the static fallback directories.
///
/// The captured value comes first so the person's own ordering decides which of
/// two installations wins. The fallback list is appended, never prepended, and
/// is a safety net for the case where capture failed or a profile trimmed it.
fn build_path_set(captured_path: Option<&str>) -> Vec<PathBuf> {
    let mut ordered = Vec::new();
    let mut seen = HashSet::new();

    let mut push = |path: PathBuf, ordered: &mut Vec<PathBuf>| {
        if path.as_os_str().is_empty() {
            return;
        }
        if seen.insert(path.clone()) {
            ordered.push(path);
        }
    };

    if let Some(captured_path) = captured_path {
        for path in std::env::split_paths(captured_path) {
            push(path, &mut ordered);
        }
    }
    for path in crate::common::toolchain::developer_tool_paths() {
        push(path, &mut ordered);
    }
    ordered
}

/// First existing executable matching any candidate name, in directory order.
///
/// Free function so discovery can search the static path set without needing a
/// captured snapshot to exist.
pub fn resolve_program_in(directories: &[PathBuf], candidates: &[&str]) -> Option<PathBuf> {
    for directory in directories {
        for candidate in candidates {
            let path = directory.join(candidate);
            if is_executable_file(&path) {
                return Some(path);
            }
        }
    }
    None
}

#[cfg(unix)]
fn is_executable_file(path: &std::path::Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    // `metadata` follows symlinks, which is required: nearly every version
    // manager installs its binaries as links into a shim directory.
    std::fs::metadata(path)
        .map(|metadata| metadata.is_file() && metadata.permissions().mode() & 0o111 != 0)
        .unwrap_or(false)
}

#[cfg(not(unix))]
fn is_executable_file(path: &std::path::Path) -> bool {
    path.is_file()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_well_formed_records() {
        let raw = b"PATH=/usr/bin:/bin\0HOME=/Users/example\0";
        let parsed = parse_env_records(raw);
        assert_eq!(parsed.get("PATH").unwrap(), "/usr/bin:/bin");
        assert_eq!(parsed.get("HOME").unwrap(), "/Users/example");
    }

    #[test]
    fn profile_banner_noise_costs_nothing() {
        // A profile that prints before `env` runs prepends its text to the
        // first record. That record is lost; every later one must survive.
        let raw = b"Welcome to the machine\nPATH=/usr/bin\0HOME=/Users/example\0";
        let parsed = parse_env_records(raw);
        assert_eq!(parsed.get("HOME").unwrap(), "/Users/example");
        assert!(!parsed.contains_key("PATH"));
    }

    #[test]
    fn drops_shell_bookkeeping_and_malformed_names() {
        let raw = b"PWD=/tmp\0SHLVL=2\0not a name=x\0A=1\0";
        let parsed = parse_env_records(raw);
        assert_eq!(parsed.keys().collect::<Vec<_>>(), vec!["A"]);
    }

    #[test]
    fn never_caches_browser_mcp_credentials() {
        let raw =
            b"EXEC_BROWSER_MCP_URL=http://127.0.0.1:1/mcp\0EXEC_BROWSER_MCP_TOKEN=token\0A=1\0";
        let parsed = parse_env_records(raw);
        assert_eq!(parsed.keys().collect::<Vec<_>>(), vec!["A"]);
    }

    #[test]
    fn newline_inside_a_value_cannot_forge_a_record() {
        let raw = b"SCRIPT=line one\nHOME=/evil\0A=1\0";
        let parsed = parse_env_records(raw);
        assert_eq!(parsed.get("SCRIPT").unwrap(), "line one\nHOME=/evil");
        assert!(!parsed.contains_key("HOME"));
    }

    #[test]
    fn value_and_count_caps_hold() {
        let huge = format!("BIG={}\0A=1\0", "x".repeat(MAX_VALUE_BYTES + 1));
        let parsed = parse_env_records(huge.as_bytes());
        assert!(!parsed.contains_key("BIG"));
        assert!(parsed.contains_key("A"));

        let many = (0..MAX_VARIABLES + 10)
            .map(|index| format!("V{index}=1\0"))
            .collect::<String>();
        assert_eq!(parse_env_records(many.as_bytes()).len(), MAX_VARIABLES);
    }

    #[test]
    fn path_set_is_deduplicated_and_prefers_captured_order() {
        let set = build_path_set(Some("/opt/first:/usr/bin:/opt/first"));
        assert_eq!(set[0], PathBuf::from("/opt/first"));
        assert_eq!(set[1], PathBuf::from("/usr/bin"));
        assert_eq!(
            set.iter()
                .filter(|p| *p == &PathBuf::from("/opt/first"))
                .count(),
            1
        );
    }

    #[test]
    fn path_set_always_includes_the_fallback_directories() {
        // Even a profile that destroys PATH must not make Exec blind.
        let set = build_path_set(Some(""));
        for fallback in crate::common::toolchain::developer_tool_paths() {
            assert!(set.contains(&fallback), "missing fallback {fallback:?}");
        }
    }

    #[test]
    fn terminal_owned_variables_are_never_handed_to_a_child() {
        let environment = LoginEnvironment {
            variables: BTreeMap::from([
                ("TERM".into(), "dumb".into()),
                ("EDITOR".into(), "vim".into()),
            ]),
            path_set: Vec::new(),
            source: LoginEnvSource::Snapshot,
        };
        let names: Vec<_> = environment
            .child_variables()
            .map(|(name, _)| name)
            .collect();
        assert_eq!(names, vec!["EDITOR"]);
    }
}
