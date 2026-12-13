//! Durable, device-local onboarding completion state stored in `app_data_dir`.
//!
//! Why: keeping onboarding completion solely in WebKit `localStorage` splits state from the rest
//! of Exec's data directory (`~/Library/Application Support/com.exec.app/`). If the data directory
//! is fresh or reset while WebKit WebsiteData persists, onboarding is skipped; conversely, if
//! WebKit evicts WebsiteData, returning users are re-onboarded.
//!
//! This store is the authoritative source of truth on disk: one small, crash-safe JSON file
//! (`onboarding-state.json`) written atomically via temp-file + fsync + rename.

use std::collections::BTreeSet;
use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};

use serde::{Deserialize, Serialize};

use crate::reliability::ServiceError;
use crate::voice_input::console_only;

const FILE_NAME: &str = "onboarding-state.json";
const SCHEMA_VERSION: u32 = 1;
const MAX_FILE_BYTES: u64 = 64 * 1024;
const MAX_ACCOUNT_ID_LEN: usize = 128;
const MAX_STORED_ACCOUNTS: usize = 64;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct OnboardingStateFile {
    version: u32,
    #[serde(default)]
    completed_accounts: BTreeSet<String>,
}

impl Default for OnboardingStateFile {
    fn default() -> Self {
        Self {
            version: SCHEMA_VERSION,
            completed_accounts: BTreeSet::new(),
        }
    }
}

/// IPC payload returned to the Console webview for an account's onboarding completion state.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OnboardingStatusView {
    pub completed: bool,
}

/// Thread-safe, disk-backed store of accounts that have finished onboarding on this machine.
pub struct OnboardingStore {
    path: PathBuf,
    completed: Mutex<BTreeSet<String>>,
}

impl OnboardingStore {
    /// Load saved completion state from `data_root/onboarding-state.json`, or start empty on a
    /// fresh install. Corrupt or oversized files are quarantined to `.json.corrupt`.
    pub fn open(data_root: &Path) -> Self {
        let path = data_root.join(FILE_NAME);
        let completed = load_file(&path);
        Self {
            path,
            completed: Mutex::new(completed),
        }
    }

    pub fn is_completed(&self, account_id: &str) -> Result<bool, ServiceError> {
        let normalized = validate_account_id(account_id)?;
        Ok(self.lock().contains(normalized))
    }

    /// Persist `account_id` as completed before updating in-memory state so disk never lags behind.
    pub fn mark_done(&self, account_id: &str) -> Result<bool, ServiceError> {
        let normalized = validate_account_id(account_id)?;
        let mut guard = self.lock();
        if guard.contains(normalized) {
            return Ok(true);
        }
        let mut next = guard.clone();
        if next.len() >= MAX_STORED_ACCOUNTS {
            // Bounded set: keep newest insertion without unbounded disk growth.
            if let Some(oldest) = next.iter().next().cloned() {
                next.remove(&oldest);
            }
        }
        next.insert(normalized.to_owned());
        save_file(&self.path, &next).map_err(|_| {
            ServiceError::new(
                "storage_unavailable",
                "Exec could not save your onboarding status. Try again.",
                true,
            )
        })?;
        *guard = next;
        Ok(true)
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, BTreeSet<String>> {
        self.completed
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }
}

fn validate_account_id(raw: &str) -> Result<&str, ServiceError> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.len() > MAX_ACCOUNT_ID_LEN
        || trimmed.chars().any(|ch| ch.is_control())
    {
        return Err(ServiceError::new(
            "invalid_arguments",
            "Invalid account identifier.",
            false,
        ));
    }
    Ok(trimmed)
}

fn load_file(path: &Path) -> BTreeSet<String> {
    match read_file(path) {
        Ok(accounts) => accounts,
        Err(error) if error.kind() == io::ErrorKind::NotFound => BTreeSet::new(),
        Err(error) => {
            tracing::warn!(
                target: "onboarding-store",
                kind = ?error.kind(),
                "onboarding state file is unusable; starting with empty state"
            );
            if error.kind() == io::ErrorKind::InvalidData {
                let _ = fs::rename(path, path.with_extension("json.corrupt"));
            }
            BTreeSet::new()
        }
    }
}

fn read_file(path: &Path) -> io::Result<BTreeSet<String>> {
    if fs::metadata(path)?.len() > MAX_FILE_BYTES {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "file too large"));
    }
    let bytes = fs::read(path)?;
    let parsed: OnboardingStateFile = serde_json::from_slice(&bytes)
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "not valid onboarding state"))?;
    if parsed.version != SCHEMA_VERSION {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "unsupported onboarding state schema version",
        ));
    }
    let valid = parsed
        .completed_accounts
        .into_iter()
        .filter(|id| validate_account_id(id).is_ok())
        .take(MAX_STORED_ACCOUNTS)
        .collect();
    Ok(valid)
}

fn save_file(path: &Path, accounts: &BTreeSet<String>) -> io::Result<()> {
    let payload = OnboardingStateFile {
        version: SCHEMA_VERSION,
        completed_accounts: accounts.clone(),
    };
    let bytes = serde_json::to_vec_pretty(&payload)
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "not serializable"))?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let staging = path.with_extension("json.tmp");
    let mut file = fs::File::create(&staging)?;
    file.write_all(&bytes)?;
    file.sync_all()?;
    drop(file);
    fs::rename(&staging, path).inspect_err(|_| {
        let _ = fs::remove_file(&staging);
    })
}

fn forbidden(message: String) -> ServiceError {
    ServiceError::new("forbidden", message, false)
}

/// Returns whether `account_id` has completed onboarding in this app data directory.
#[tauri::command(rename_all = "snake_case")]
pub fn onboarding_state_get<R: tauri::Runtime>(
    webview: tauri::Webview<R>,
    state: tauri::State<'_, Arc<OnboardingStore>>,
    account_id: String,
) -> Result<OnboardingStatusView, ServiceError> {
    console_only(&webview).map_err(forbidden)?;
    let completed = state.is_completed(&account_id)?;
    Ok(OnboardingStatusView { completed })
}

/// Marks `account_id` as having completed onboarding, persisted atomically to `app_data_dir`.
#[tauri::command(rename_all = "snake_case")]
pub async fn onboarding_state_mark_done<R: tauri::Runtime>(
    webview: tauri::Webview<R>,
    state: tauri::State<'_, Arc<OnboardingStore>>,
    account_id: String,
) -> Result<OnboardingStatusView, ServiceError> {
    console_only(&webview).map_err(forbidden)?;
    let store = state.inner().clone();
    let completed = tauri::async_runtime::spawn_blocking(move || store.mark_done(&account_id))
        .await
        .map_err(|_| ServiceError::internal())??;
    Ok(OnboardingStatusView { completed })
}

#[cfg(test)]
#[path = "tests.rs"]
mod tests;
