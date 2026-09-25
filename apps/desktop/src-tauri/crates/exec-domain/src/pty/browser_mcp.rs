//! Safe terminal injection for the app-owned Browser MCP endpoint.
//!
//! Verified CLIs receive their native `mcp add` subcommand (or Cursor's
//! configuration file) and have `exec-browser` removed on session exit.
//! Unverified CLIs receive the environment variables as fallback.

use std::ffi::OsString;
use std::fs;
use std::path::{Path, PathBuf};

use portable_pty::CommandBuilder;
use url::Url;

const URL_ENV: &str = "EXEC_BROWSER_MCP_URL";
const TOKEN_ENV: &str = "EXEC_BROWSER_MCP_TOKEN";
const BRIDGE_DIR_ENV: &str = "EXEC_BROWSER_MCP_BRIDGE_DIR";
const BRIDGE_NAME: &str = "exec-browser-mcp";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum TerminalAgentKind {
    Cursor,
    Copilot,
    QwenCode,
    GrokBuild,
    CommandCode,
    Antigravity,
    Droid,
    Hermes,
    PrimeAgent,
    KimiCode,
}

pub(super) fn detect_agent(program: &Path) -> Option<TerminalAgentKind> {
    let name = program.file_name()?.to_str()?;
    match name {
        "cursor-agent" => Some(TerminalAgentKind::Cursor),
        "copilot" => Some(TerminalAgentKind::Copilot),
        "qwen" => Some(TerminalAgentKind::QwenCode),
        "grok" => Some(TerminalAgentKind::GrokBuild),
        "command-code" => Some(TerminalAgentKind::CommandCode),
        "agy" | "antigravity" => Some(TerminalAgentKind::Antigravity),
        "droid" => Some(TerminalAgentKind::Droid),
        "hermes" => Some(TerminalAgentKind::Hermes),
        "prime-agent" => Some(TerminalAgentKind::PrimeAgent),
        "kimi" => Some(TerminalAgentKind::KimiCode),
        _ => None,
    }
}

pub(crate) struct BrowserMcpTeardown {
    program: String,
    remove_args: Vec<String>,
    cwd: PathBuf,
}

impl Drop for BrowserMcpTeardown {
    fn drop(&mut self) {
        if !self.remove_args.is_empty() {
            let mut cmd = std::process::Command::new(&self.program);
            cmd.args(&self.remove_args)
                .current_dir(&self.cwd)
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null());
            let _ = cmd.status();
        }
    }
}

pub(super) struct TerminalBrowserMcp {
    url: String,
    token: String,
    bridge_directory: Option<PathBuf>,
    teardown: Option<BrowserMcpTeardown>,
}

impl TerminalBrowserMcp {
    /// Prepare browser MCP for a recognized terminal agent.
    pub(super) fn prepare(program: &Path, cwd: &Path) -> Result<Option<Self>, String> {
        let Some(agent) = detect_agent(program) else {
            return Ok(None);
        };
        let environment_present = std::env::var_os(URL_ENV).is_some()
            && std::env::var_os(TOKEN_ENV).is_some();
        if !environment_present {
            return Ok(None);
        }
        let (url, token) = Self::credentials_from_environment().ok_or_else(|| {
            "Browser control could not be prepared for this terminal agent.".to_owned()
        })?;

        let bridge_directory = std::env::var_os(BRIDGE_DIR_ENV)
            .map(PathBuf::from)
            .and_then(|p| fs::canonicalize(p).ok())
            .filter(|p| is_executable_file(&p.join(BRIDGE_NAME)));

        if matches!(agent, TerminalAgentKind::Cursor) && bridge_directory.is_none() {
            return Err("Browser control could not be prepared for this terminal agent.".to_owned());
        }

        let mut teardown = None;

        if matches!(agent, TerminalAgentKind::Cursor) {
            super::browser_mcp_config::write_cursor_config(cwd)?;
        } else if let Some((add_args, remove_args)) = cli_args_for_agent(agent, &url, &token) {
            run_cli_mcp_add(program, &add_args, cwd);
            teardown = Some(BrowserMcpTeardown {
                program: program.to_string_lossy().to_string(),
                remove_args,
                cwd: cwd.to_path_buf(),
            });
        }

        Ok(Some(Self {
            url,
            token,
            bridge_directory,
            teardown,
        }))
    }

    pub(super) fn take_teardown(&mut self) -> Option<BrowserMcpTeardown> {
        self.teardown.take()
    }

    fn credentials_from_environment() -> Option<(String, String)> {
        let url = std::env::var(URL_ENV).ok()?;
        let token = std::env::var(TOKEN_ENV).ok()?;
        valid_endpoint(&url).then_some(())?;
        valid_token(&token).then_some(())?;
        Some((url, token))
    }

    pub(super) fn apply(
        &self,
        command: &mut CommandBuilder,
        current_path: OsString,
    ) -> Result<(), String> {
        if let Some(bridge_directory) = &self.bridge_directory {
            let path = std::env::join_paths(
                std::iter::once(bridge_directory.clone())
                    .chain(std::env::split_paths(&current_path)),
            )
            .map_err(|_| "Browser control could not be prepared for this terminal agent.".to_owned())?;
            command.env("PATH", path);
        } else {
            command.env("PATH", current_path);
        }
        command.env(URL_ENV, &self.url);
        command.env(TOKEN_ENV, &self.token);
        Ok(())
    }
}

fn cli_args_for_agent(
    agent: TerminalAgentKind,
    url: &str,
    token: &str,
) -> Option<(Vec<String>, Vec<String>)> {
    match agent {
        TerminalAgentKind::Copilot => Some((
            vec![
                "mcp".into(), "add".into(),
                "--transport".into(), "http".into(),
                "--header".into(), format!("Authorization: Bearer {token}"),
                "exec-browser".into(), url.to_owned(),
            ],
            vec!["mcp".into(), "remove".into(), "exec-browser".into()],
        )),
        TerminalAgentKind::QwenCode => Some((
            vec![
                "mcp".into(), "add".into(),
                "-s".into(), "project".into(),
                "-t".into(), "http".into(),
                "-H".into(), format!("Authorization: Bearer {token}"),
                "exec-browser".into(), url.to_owned(),
            ],
            vec!["mcp".into(), "remove".into(), "-s".into(), "project".into(), "exec-browser".into()],
        )),
        TerminalAgentKind::GrokBuild => Some((
            vec![
                "mcp".into(), "add".into(),
                "-t".into(), "http".into(),
                "-s".into(), "project".into(),
                "-H".into(), format!("Authorization: Bearer {token}"),
                "exec-browser".into(), url.to_owned(),
            ],
            vec!["mcp".into(), "remove".into(), "-s".into(), "project".into(), "exec-browser".into()],
        )),
        TerminalAgentKind::CommandCode => Some((
            vec![
                "mcp".into(), "add".into(),
                "-t".into(), "http".into(),
                "-H".into(), format!("Authorization: Bearer {token}"),
                "-s".into(), "project".into(),
                "exec-browser".into(), url.to_owned(),
            ],
            vec!["mcp".into(), "remove".into(), "-s".into(), "project".into(), "exec-browser".into()],
        )),
        TerminalAgentKind::Antigravity | TerminalAgentKind::Droid => Some((
            vec![
                "mcp".into(), "add".into(),
                "--type".into(), "http".into(),
                "--header".into(), format!("Authorization: Bearer {token}"),
                "exec-browser".into(), url.to_owned(),
            ],
            vec!["mcp".into(), "remove".into(), "exec-browser".into()],
        )),
        TerminalAgentKind::Cursor
        | TerminalAgentKind::Hermes
        | TerminalAgentKind::PrimeAgent
        | TerminalAgentKind::KimiCode => None,
    }
}

fn run_cli_mcp_add(program: &Path, args: &[String], cwd: &Path) {
    let mut cmd = std::process::Command::new(program);
    cmd.args(args)
        .current_dir(cwd)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    let _ = cmd.status();
}

fn valid_endpoint(value: &str) -> bool {
    let Ok(url) = Url::parse(value.trim()) else {
        return false;
    };
    url.scheme() == "http"
        && url.host_str() == Some("127.0.0.1")
        && url.port().is_some()
        && url.path() == "/mcp"
        && url.username().is_empty()
        && url.password().is_none()
        && url.query().is_none()
        && url.fragment().is_none()
}

fn valid_token(value: &str) -> bool {
    !value.is_empty() && value.len() <= 256 && value.bytes().all(|byte| byte.is_ascii_graphic())
}

fn is_executable_file(path: &Path) -> bool {
    let Ok(metadata) = fs::symlink_metadata(path) else {
        return false;
    };
    if !metadata.is_file() || metadata.file_type().is_symlink() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;

        metadata.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    {
        true
    }
}

#[cfg(test)]
#[path = "browser_mcp_tests.rs"]
mod tests;
