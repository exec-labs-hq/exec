//! Runtime OSS OpenRouter enablement gate for daemon-owned memory work.
//!
//! Commercial mode (`EXEC_OSS_MODE` unset or false) is permanently enabled with
//! zero synchronization overhead. In OSS mode, background loops and MCP tool
//! paths suspend on a `tokio::sync::Notify` without polling timers until an
//! OpenRouter key is configured.

use std::io::ErrorKind;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use serde::Deserialize;
use tokio::sync::Notify;

const OSS_PROVIDERS_FILENAME: &str = "oss-providers.json";

#[derive(Deserialize)]
struct StoredProvidersFile {
    #[serde(default)]
    openrouter: Option<StoredProviderEntry>,
}

#[derive(Deserialize)]
struct StoredProviderEntry {
    state: String,
    #[serde(default)]
    api_key: Option<String>,
}

/// The mode string this binary runs with. Release builds use only the value baked in at compile time,
/// so a packaged commercial binary cannot be flipped into OSS mode by its launch environment; debug
/// builds also honor the runtime variable for development and QA. Mirrors the desktop shell's rule.
fn configured_oss_mode() -> Option<String> {
    #[cfg(debug_assertions)]
    {
        std::env::var("EXEC_OSS_MODE")
            .ok()
            .or_else(|| option_env!("EXEC_OSS_MODE").map(str::to_owned))
    }
    #[cfg(not(debug_assertions))]
    {
        option_env!("EXEC_OSS_MODE").map(str::to_owned)
    }
}

pub struct OssMemoryGate {
    oss_mode: bool,
    openrouter_configured: AtomicBool,
    notify: Notify,
}

impl OssMemoryGate {
    pub fn new(oss_mode: bool, openrouter_configured: bool) -> Arc<Self> {
        Arc::new(Self {
            oss_mode,
            openrouter_configured: AtomicBool::new(openrouter_configured),
            notify: Notify::new(),
        })
    }

    /// Commercial-mode and test-default gate: `is_enabled()` is always `true`.
    pub fn enabled_always() -> Arc<Self> {
        Self::new(false, true)
    }

    /// Resolves initial OSS mode and OpenRouter availability from process env
    /// and `<data_root>/oss-providers.json`.
    pub fn from_data_root(data_root: &Path) -> Arc<Self> {
        let oss_env = configured_oss_mode();
        let openrouter_env = std::env::var("OPENROUTER_API_KEY").ok();
        Self::from_data_root_with_env(data_root, oss_env.as_deref(), openrouter_env.as_deref())
    }

    pub fn from_data_root_with_env(
        data_root: &Path,
        oss_mode_env: Option<&str>,
        openrouter_api_key_env: Option<&str>,
    ) -> Arc<Self> {
        if !parse_oss_mode(oss_mode_env) {
            return Self::enabled_always();
        }
        let configured = resolve_initial_openrouter(data_root, openrouter_api_key_env);
        Self::new(true, configured)
    }

    pub fn is_oss_mode(&self) -> bool {
        self.oss_mode
    }

    pub fn is_enabled(&self) -> bool {
        !self.oss_mode || self.openrouter_configured.load(Ordering::Acquire)
    }

    pub fn set_openrouter_configured(&self, configured: bool) {
        self.openrouter_configured
            .store(configured, Ordering::Release);
        tracing::info!(
            target: "memory",
            oss_mode = self.oss_mode,
            configured,
            "memory oss configuration updated"
        );
        if configured {
            self.notify.notify_waiters();
        }
    }

    /// Suspends without polling timers until `is_enabled()` becomes `true`.
    pub async fn wait_until_enabled(&self) {
        if self.is_enabled() {
            return;
        }
        loop {
            let notified = self.notify.notified();
            tokio::pin!(notified);
            notified.as_mut().enable();
            if self.is_enabled() {
                return;
            }
            notified.await;
        }
    }
}

fn parse_oss_mode(raw: Option<&str>) -> bool {
    matches!(
        raw.map(str::trim),
        Some(v) if v.eq_ignore_ascii_case("1") || v.eq_ignore_ascii_case("true")
    )
}

fn non_empty_trimmed(raw: Option<&str>) -> bool {
    raw.is_some_and(|v| !v.trim().is_empty())
}

fn resolve_initial_openrouter(data_root: &Path, openrouter_env: Option<&str>) -> bool {
    let path = data_root.join(OSS_PROVIDERS_FILENAME);
    match std::fs::read_to_string(&path) {
        Ok(contents) => match serde_json::from_str::<StoredProvidersFile>(&contents) {
            Ok(parsed) => match parsed.openrouter {
                Some(entry) if entry.state == "set" => non_empty_trimmed(entry.api_key.as_deref()),
                Some(entry) if entry.state == "cleared" => false,
                Some(_) => {
                    tracing::warn!(
                        target: "memory",
                        "oss providers file has unrecognized openrouter state; falling back to env"
                    );
                    non_empty_trimmed(openrouter_env)
                }
                None => non_empty_trimmed(openrouter_env),
            },
            Err(_) => {
                tracing::warn!(
                    target: "memory",
                    "oss providers file could not be parsed; falling back to env"
                );
                non_empty_trimmed(openrouter_env)
            }
        },
        Err(err) if err.kind() == ErrorKind::NotFound => non_empty_trimmed(openrouter_env),
        Err(err) => {
            tracing::warn!(
                target: "memory",
                kind = ?err.kind(),
                "oss providers file could not be read; falling back to env"
            );
            non_empty_trimmed(openrouter_env)
        }
    }
}

#[cfg(test)]
#[path = "oss_gate_tests.rs"]
mod tests;
