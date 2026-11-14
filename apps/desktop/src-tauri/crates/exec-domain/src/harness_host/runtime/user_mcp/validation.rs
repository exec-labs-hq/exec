use super::{invalid, Registry, Server};
use crate::reliability::ServiceError;
use std::collections::BTreeSet;

const MAX_SERVERS: usize = 16;

pub(super) fn supported(harness: &str) -> bool {
    matches!(
        harness,
        "claude_code"
            | "codex"
            | "opencode"
            | "kimi_code"
            | "copilot"
            | "grok_build"
            | "antigravity_cli"
            | "cursor"
            | "muse_code"
            | "hermes"
            | "omp"
            | "terminal:curated:copilot"
    )
}
fn scalar(value: &str) -> bool {
    value.len() <= 4096 && !value.chars().any(char::is_control)
}
fn pairs(values: &std::collections::BTreeMap<String, String>, env: bool) -> bool {
    values.len() <= 64
        && (env
            || values
                .keys()
                .map(|k| k.to_ascii_lowercase())
                .collect::<BTreeSet<_>>()
                .len()
                == values.len())
        && values.iter().all(|(key, value)| {
            !key.is_empty()
                && key.len() <= 128
                && scalar(value)
                && if env {
                    key.bytes().enumerate().all(|(i, b)| {
                        b == b'_' || b.is_ascii_alphabetic() || (i > 0 && b.is_ascii_digit())
                    }) && !key.to_ascii_uppercase().starts_with("EXEC_")
                } else {
                    key.bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"!#$%&'*+-.^_`|~".contains(&b))
                }
        })
}
/// A shell given an inline script, such as `bash -c ...`. This catches only that obvious
/// shape to prevent mistakes. A wrapper program can still start a shell, so it is not a
/// security boundary: the saved command always runs with the agent's own authority.
pub(super) fn inline_shell_script(command: &str, args: &[String]) -> bool {
    let executable = std::path::Path::new(command)
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let lowered = |arg: &String| arg.to_ascii_lowercase();
    match executable.strip_suffix(".exe").unwrap_or(&executable) {
        "cmd" => args.iter().any(|arg| lowered(arg) == "/c"),
        "powershell" | "pwsh" => args
            .iter()
            .any(|arg| matches!(lowered(arg).as_str(), "-c" | "-command" | "-encodedcommand")),
        "sh" | "bash" | "zsh" | "fish" | "dash" => {
            // Options end at `--` or the first operand: later arguments belong to the
            // script. `-o`/`+o` consume the next argument as their value.
            let mut value = false;
            for arg in args {
                if std::mem::take(&mut value) {
                    continue;
                }
                if arg == "--" || !(arg.starts_with('-') || arg.starts_with('+')) {
                    return false;
                }
                // A short-option bundle (`-c`, `-lc`, `-ic`) with the command flag.
                if arg.starts_with('-')
                    && arg[1..].bytes().all(|b| b.is_ascii_alphabetic())
                    && lowered(arg).contains('c')
                {
                    return true;
                }
                value = matches!(arg.as_str(), "-o" | "+o" | "-O" | "+O");
            }
            false
        }
        _ => false,
    }
}
fn valid(server: &Server) -> bool {
    let name = &server.name;
    let lowered = name.to_ascii_lowercase();
    if server.id.len() > 80
        || server.id.is_empty()
        || !supported(&server.harness_id)
        || name.is_empty()
        || name.len() > 64
        || !name.as_bytes()[0].is_ascii_alphabetic()
        || !name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
        || lowered == "exec"
        || lowered.starts_with("exec_")
        || lowered.starts_with("exec-canvas-")
        || !pairs(&server.env, true)
        || !pairs(&server.headers, false)
    {
        return false;
    }
    match server.kind.as_str() {
        "stdio" => {
            let Some(command) = server.command.as_deref() else {
                return false;
            };
            !command.trim().is_empty()
                && scalar(command)
                && server.url.is_none()
                && server.headers.is_empty()
                && server.args.len() <= 128
                && server.args.iter().all(|s| scalar(s))
                && !inline_shell_script(command, &server.args)
        }
        "http" => {
            if !matches!(
                server.harness_id.as_str(),
                "claude_code" | "codex" | "opencode" | "terminal:curated:copilot"
            ) || server.command.is_some()
                || !server.args.is_empty()
                || !server.env.is_empty()
            {
                return false;
            }
            let Some(raw) = server.url.as_deref().filter(|s| scalar(s)) else {
                return false;
            };
            let Ok(url) = url::Url::parse(raw) else {
                return false;
            };
            let loopback = url.host().is_some_and(|host| match host {
                url::Host::Domain(domain) => domain.eq_ignore_ascii_case("localhost"),
                url::Host::Ipv4(ip) => ip.is_loopback(),
                url::Host::Ipv6(ip) => ip.is_loopback(),
            });
            url.host().is_some()
                && url.username().is_empty()
                && url.password().is_none()
                && url.fragment().is_none()
                && (server.harness_id != "terminal:curated:copilot" || url.query().is_none())
                && (url.scheme() == "https" || (url.scheme() == "http" && loopback))
        }
        _ => false,
    }
}
/// Keeps the entries that satisfy today's rules, first occurrence winning. Rules can tighten
/// between releases, so one stale entry must not make the whole registry unreadable.
pub(super) fn usable(stored: Vec<serde_json::Value>) -> Vec<Server> {
    let mut names = BTreeSet::new();
    let mut ids = BTreeSet::new();
    let mut kept = Vec::new();
    for value in stored {
        let Ok(server) = serde_json::from_value::<Server>(value) else {
            continue;
        };
        if kept.len() < MAX_SERVERS
            && valid(&server)
            && names.insert((server.harness_id.clone(), server.name.to_ascii_lowercase()))
            && ids.insert(server.id.clone())
        {
            kept.push(server);
        }
    }
    kept
}
pub(super) fn registry(registry: &Registry) -> Result<(), ServiceError> {
    let mut names = BTreeSet::new();
    let mut ids = BTreeSet::new();
    if registry.revision > 9_007_199_254_740_991
        || registry.servers.len() > MAX_SERVERS
        || registry.servers.iter().any(|s| {
            !valid(s)
                || !names.insert((s.harness_id.clone(), s.name.to_ascii_lowercase()))
                || !ids.insert(&s.id)
        })
    {
        return Err(invalid());
    }
    Ok(())
}
