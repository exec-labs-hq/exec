//! Audited vendor sign-in launcher for all 12 managed coding agents.
//!
//! Launches each vendor's official login or setup flow with discrete argument
//! vectors (never `sh -c`) so browser OAuth flows, device-code prompts, and
//! interactive provider pickers are visible to the person without exposing
//! credentials to Exec.

use std::path::{Path, PathBuf};
use std::sync::LazyLock;

use tokio::sync::Mutex;

#[cfg(not(target_os = "macos"))]
use crate::operation::policy::HARNESS_AUTH;
#[cfg(not(target_os = "macos"))]
use crate::operation::process::{self, ProcessSpec};
use crate::reliability::ServiceError;

static SIGN_IN_LAUNCH_LOCK: LazyLock<Mutex<()>> = LazyLock::new(|| Mutex::new(()));

pub(super) struct SignInCommandSpec {
    pub default_binary: &'static str,
    pub args: &'static [&'static str],
}

pub(super) fn sign_in_spec_for_harness(harness_id: &str) -> Option<SignInCommandSpec> {
    match harness_id {
        "claude_code" => Some(SignInCommandSpec {
            default_binary: "claude",
            args: &["auth", "login"],
        }),
        "codex" => Some(SignInCommandSpec {
            default_binary: "codex",
            args: &["login"],
        }),
        "copilot" => Some(SignInCommandSpec {
            default_binary: "copilot",
            args: &["login"],
        }),
        "cursor" => Some(SignInCommandSpec {
            default_binary: "cursor-agent",
            args: &["login"],
        }),
        "kimi_code" => Some(SignInCommandSpec {
            default_binary: "kimi",
            args: &["login"],
        }),
        "grok_build" => Some(SignInCommandSpec {
            default_binary: "grok",
            args: &["login"],
        }),
        "muse_code" => Some(SignInCommandSpec {
            default_binary: "muse",
            args: &["login"],
        }),
        "hermes" => Some(SignInCommandSpec {
            default_binary: "hermes",
            args: &["setup"],
        }),
        "omp" => Some(SignInCommandSpec {
            default_binary: "omp",
            args: &["login"],
        }),
        "opencode" => Some(SignInCommandSpec {
            default_binary: "opencode",
            args: &["auth", "login"],
        }),
        "pi" => Some(SignInCommandSpec {
            default_binary: "pi",
            args: &[],
        }),
        "antigravity_cli" => Some(SignInCommandSpec {
            default_binary: "agy",
            args: &[],
        }),
        _ => None,
    }
}

pub(super) fn resolve_sign_in_executable(
    configured_override: Option<&str>,
    default_binary: &str,
) -> PathBuf {
    if let Some(custom) = configured_override.filter(|value| !value.trim().is_empty()) {
        return PathBuf::from(custom);
    }
    let mut search_dirs: Vec<PathBuf> = Vec::new();
    if let Some(home) = std::env::var_os("HOME").map(PathBuf::from) {
        search_dirs.push(home.join(".local/bin"));
        search_dirs.push(home.join(".bun/bin"));
        search_dirs.push(home.join(".cargo/bin"));
        search_dirs.push(home.join(".npm-global/bin"));
        search_dirs.push(home.join(".opencode/bin"));
        search_dirs.push(home.join(".grok/bin"));
        search_dirs.push(home.join(".kimi-code/bin"));
        search_dirs.push(home.join(".kimi/bin"));
    }
    search_dirs.push(PathBuf::from("/opt/homebrew/bin"));
    search_dirs.push(PathBuf::from("/usr/local/bin"));
    if let Some(path_var) = std::env::var_os("PATH") {
        search_dirs.extend(std::env::split_paths(&path_var));
    }
    for dir in search_dirs {
        let candidate = dir.join(default_binary);
        if is_executable_file(&candidate) {
            return candidate;
        }
    }
    PathBuf::from(default_binary)
}

pub(super) async fn spawn_vendor_sign_in(
    harness_id: &str,
    configured_override: Option<&str>,
) -> Result<(), ServiceError> {
    let Some(spec) = sign_in_spec_for_harness(harness_id) else {
        return Err(ServiceError::new(
            "harness_setting_unavailable",
            "This coding agent does not support sign-in from Exec yet.",
            false,
        ));
    };
    let resolved = resolve_sign_in_executable(configured_override, spec.default_binary);
    let _guard = SIGN_IN_LAUNCH_LOCK.lock().await;

    #[cfg(target_os = "macos")]
    {
        super::sign_in_terminal_macos::launch_in_single_macos_terminal(&resolved, spec.args).await
    }

    #[cfg(not(target_os = "macos"))]
    {
        let args: Vec<std::ffi::OsString> =
            spec.args.iter().map(std::ffi::OsString::from).collect();
        tokio::spawn(async move {
            let _ = process::run(
                ProcessSpec::new(resolved, HARNESS_AUTH)
                    .args(args)
                    .output_limit_bytes(64 * 1024),
                None,
            )
            .await;
        });
        Ok(())
    }
}

fn is_executable_file(path: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::metadata(path)
            .map(|meta| meta.is_file() && (meta.permissions().mode() & 0o111 != 0))
            .unwrap_or(false)
    }
    #[cfg(not(unix))]
    {
        path.is_file()
    }
}

#[cfg(test)]
#[path = "sign_in_launcher_tests.rs"]
mod tests;
