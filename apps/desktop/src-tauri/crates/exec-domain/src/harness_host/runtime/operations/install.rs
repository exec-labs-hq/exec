//! Reviewed, person-initiated vendor installs. Installation never enables an agent.
//! Only IDs come from React; all executable inputs are compiled in.

#[cfg(target_os = "macos")]
use std::ffi::OsString;
use std::future::Future;
use std::path::PathBuf;
use tokio::sync::Mutex;

use crate::reliability::ServiceError;

/// Refuses overlapping launches rather than queuing more Terminal windows.
static INSTALL_LAUNCH_LOCK: Mutex<()> = Mutex::const_new(());

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum InstallPlan {
    Npm(&'static str),
    Script {
        url: &'static str,
        interpreter: &'static str,
    },
}

/// Verified 2026-11-16. Sources: docs/research/agent-installers.md.
/// Channels are npm latest or the vendor's stable/current script installer.
/// Qualified terminal IDs deliberately exclude custom agent definitions.
pub(super) fn install_plan_for_harness(harness_id: &str) -> Option<InstallPlan> {
    use InstallPlan::{Npm, Script};
    Some(match harness_id {
        "claude_code" => Npm("@anthropic-ai/claude-code@latest"),
        "codex" => Npm("@openai/codex@latest"),
        "copilot" => Npm("@github/copilot@latest"),
        "pi" => Npm("@earendil-works/pi-coding-agent@latest"),
        "kimi_code" => Npm("@moonshot-ai/kimi-code@latest"),
        "opencode" => Npm("@opencode/cli@latest"),
        "grok_build" => Script {
            url: "https://x.ai/cli/install.sh",
            interpreter: "/bin/bash",
        },
        "antigravity_cli" => Script {
            url: "https://antigravity.google/cli/install.sh",
            interpreter: "/bin/bash",
        },
        "cursor" => Script {
            url: "https://cursor.com/install",
            interpreter: "/bin/bash",
        },
        "muse_code" => Script {
            url: "https://dev.meta.ai/install.sh",
            interpreter: "/bin/bash",
        },
        "hermes" => Script {
            url: "https://hermes-agent.nousresearch.com/install.sh",
            interpreter: "/bin/bash",
        },
        "omp" => Script {
            url: "https://omp.sh/install",
            interpreter: "/bin/sh",
        },
        "terminal:curated:prime_agent" => Script {
            url: "https://app.primeintellect.ai/prime-agent/install.sh",
            interpreter: "/bin/sh",
        },
        "terminal:curated:droid" => Script {
            url: "https://app.factory.ai/cli",
            interpreter: "/bin/sh",
        },
        "terminal:curated:mistral_vibe" => Script {
            url: "https://mistral.ai/vibe/install.sh",
            interpreter: "/bin/bash",
        },
        _ => return None,
    })
}

/// Returns after Terminal accepts the command. The person watches/cancels the
/// vendor process there; Exec rechecks discovery when they return.
pub async fn harness_install_agent(harness_id: String) -> Result<(), ServiceError> {
    harness_install_agent_with(
        &harness_id,
        default_resolve_npm,
        launch_npm_plan,
        launch_script_plan,
    )
    .await
}

pub(super) async fn harness_install_agent_with<
    ResolveNpm,
    ResolveFut,
    LaunchNpm,
    NpmFut,
    LaunchScript,
    ScriptFut,
>(
    harness_id: &str,
    resolve_npm: ResolveNpm,
    launch_npm: LaunchNpm,
    launch_script: LaunchScript,
) -> Result<(), ServiceError>
where
    ResolveNpm: FnOnce() -> ResolveFut,
    ResolveFut: Future<Output = Option<PathBuf>>,
    LaunchNpm: FnOnce(&'static str) -> NpmFut,
    NpmFut: Future<Output = Result<(), ServiceError>>,
    LaunchScript: FnOnce(&'static str, &'static str) -> ScriptFut,
    ScriptFut: Future<Output = Result<(), ServiceError>>,
{
    let plan = install_plan_for_harness(harness_id).ok_or_else(install_unavailable)?;
    let _guard = INSTALL_LAUNCH_LOCK.try_lock().map_err(|_| {
        ServiceError::new(
            "harness_install_busy",
            "Another agent install is opening. Try again shortly.",
            true,
        )
    })?;
    match plan {
        InstallPlan::Npm(package) => {
            if resolve_npm().await.is_none() {
                return Err(npm_missing());
            }
            launch_npm(package).await
        }
        InstallPlan::Script { url, interpreter } => launch_script(url, interpreter).await,
    }
}

pub(super) fn resolve_npm_in_paths(paths: &[PathBuf]) -> Option<PathBuf> {
    crate::common::login_env::resolve_program_in(paths, &["npm"])
}

async fn default_resolve_npm() -> Option<PathBuf> {
    #[cfg(target_os = "macos")]
    {
        tokio::task::spawn_blocking(|| {
            let mut paths: Vec<PathBuf> =
                std::env::split_paths(&crate::common::login_env::login_environment().child_path())
                    .collect();
            for extra in ["/opt/homebrew/bin", "/usr/local/bin"] {
                let candidate = PathBuf::from(extra);
                if !paths.contains(&candidate) {
                    paths.push(candidate);
                }
            }
            resolve_npm_in_paths(&paths)
        })
        .await
        .ok()
        .flatten()
    }
    #[cfg(not(target_os = "macos"))]
    {
        None
    }
}

async fn launch_npm_plan(package: &'static str) -> Result<(), ServiceError> {
    #[cfg(target_os = "macos")]
    {
        let args = ["install", "-g", package].map(OsString::from);
        super::install_terminal_macos::launch_in_new_macos_terminal("npm", &args).await
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = package;
        Err(install_unavailable())
    }
}

async fn launch_script_plan(
    url: &'static str,
    interpreter: &'static str,
) -> Result<(), ServiceError> {
    #[cfg(target_os = "macos")]
    {
        let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(40);
        let prepared = super::install_script::prepare(url).await?;
        let args = prepared.arguments(interpreter);
        super::install_terminal_macos::launch_in_new_macos_terminal("/bin/bash", &args).await?;
        // run.sh owns cleanup after Terminal opens the private files.
        prepared.handoff(deadline).await
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (url, interpreter);
        Err(install_unavailable())
    }
}

fn npm_missing() -> ServiceError {
    ServiceError::new(
        "harness_install_npm_missing",
        "Install Node.js first so npm is available, then install this coding agent.",
        false,
    )
}

fn install_unavailable() -> ServiceError {
    ServiceError::new(
        "harness_install_unavailable",
        "This coding agent cannot be installed from Exec yet.",
        false,
    )
}

#[cfg(test)]
#[path = "install_tests.rs"]
mod tests;
