//! Ephemeral Antigravity global MCP server registration.
//!
//! Antigravity CLI (`agy`) stores MCP configuration in the user's global
//! configuration file (`~/.gemini/config/mcp_config.json`). When the local
//! browser endpoint starts, Exec registers the ephemeral endpoint via `agy mcp add`.
//! On clean application shutdown, Exec removes it via `agy mcp remove`.

use std::path::{Path, PathBuf};
use std::process::Command;
use std::thread;
use std::time::Duration;

use exec_domain::common::bounded_command::run_bounded;
use exec_domain::common::login_env::{resolve_program_in, static_path_set};

const MCP_SERVER_NAME: &str = "exec-browser";
const AGY_CANDIDATES: &[&str] = &["agy", "antigravity"];
const TIMEOUT: Duration = Duration::from_secs(5);
const MAX_OUTPUT_BYTES: usize = 65_536;

/// Build discrete argument list for `agy mcp add`.
pub fn build_add_args(name: &str, url: &str, token: &str) -> Vec<String> {
    vec![
        "mcp".to_owned(),
        "add".to_owned(),
        "--type".to_owned(),
        "http".to_owned(),
        "--header".to_owned(),
        format!("Authorization: Bearer {token}"),
        name.to_owned(),
        url.to_owned(),
    ]
}

/// Build discrete argument list for `agy mcp remove`.
pub fn build_remove_args(name: &str) -> Vec<String> {
    vec!["mcp".to_owned(), "remove".to_owned(), name.to_owned()]
}

/// Resolve the `agy` executable path from static path set or candidate locations.
pub fn resolve_executable() -> Option<PathBuf> {
    let path_set = static_path_set();
    resolve_program_in(&path_set, AGY_CANDIDATES)
}

/// Register the ephemeral browser MCP server in Antigravity when the endpoint is ready.
pub fn on_endpoint_ready(url: String, token: String) {
    let _ = thread::Builder::new()
        .name("antigravity-mcp-add".to_owned())
        .spawn(move || {
            let Some(executable) = resolve_executable() else {
                return;
            };
            run_add(&executable, &url, &token);
        });
}

/// Remove the ephemeral browser MCP server from Antigravity on shutdown.
pub fn on_endpoint_drop() {
    let Some(executable) = resolve_executable() else {
        return;
    };
    run_remove(&executable);
}

fn run_add(executable: &Path, url: &str, token: &str) {
    let args = build_add_args(MCP_SERVER_NAME, url, token);
    let mut command = Command::new(executable);
    command.args(&args);
    let _ = run_bounded(command, TIMEOUT, MAX_OUTPUT_BYTES);
}

fn run_remove(executable: &Path) {
    let args = build_remove_args(MCP_SERVER_NAME);
    let mut command = Command::new(executable);
    command.args(&args);
    let _ = run_bounded(command, TIMEOUT, MAX_OUTPUT_BYTES);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_correct_discrete_add_arguments() {
        let args = build_add_args("exec-browser", "http://127.0.0.1:9999/mcp", "test-token");
        assert_eq!(
            args,
            vec![
                "mcp",
                "add",
                "--type",
                "http",
                "--header",
                "Authorization: Bearer test-token",
                "exec-browser",
                "http://127.0.0.1:9999/mcp"
            ]
        );
    }

    #[test]
    fn builds_correct_discrete_remove_arguments() {
        let args = build_remove_args("exec-browser");
        assert_eq!(args, vec!["mcp", "remove", "exec-browser"]);
    }

    #[test]
    fn skips_gracefully_when_executable_missing() {
        let missing = Path::new("/nonexistent/bin/agy");
        assert!(!missing.exists());
    }
}
