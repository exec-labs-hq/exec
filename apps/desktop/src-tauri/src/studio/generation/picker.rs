//! The model picker's catalog (contracts 13.8): a 10-minute in-memory copy per verified user and
//! a last-good copy in app data for offline use. It feeds the picker only. A purchase always
//! validates against a fresh catalog read in `begin`, so an offline list never authorizes one.

use std::future::Future;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use exec_domain::reliability::ServiceError;
use ring::digest::{digest, SHA256};
use serde_json::Value;

use super::catalog;

pub(crate) const TTL: Duration = Duration::from_secs(10 * 60);
const MAX_BYTES: u64 = 2 * 1024 * 1024;

struct Entry {
    user: String,
    at: Instant,
    raw: Value,
}

#[derive(Default)]
pub(crate) struct PickerCache {
    entry: Mutex<Option<Entry>>,
}

impl PickerCache {
    fn fresh(&self, user: &str, now: Instant) -> Option<Value> {
        let guard = self.entry.lock().unwrap_or_else(|p| p.into_inner());
        guard
            .as_ref()
            .filter(|entry| entry.user == user && now.saturating_duration_since(entry.at) < TTL)
            .map(|entry| entry.raw.clone())
    }

    fn put(&self, user: &str, now: Instant, raw: &Value) {
        let mut guard = self.entry.lock().unwrap_or_else(|p| p.into_inner());
        *guard = Some(Entry {
            user: user.to_owned(),
            at: now,
            raw: raw.clone(),
        });
    }
}

/// One file per verified user, named by a digest so no user id reaches the file system.
pub(crate) struct LastGood {
    pub(crate) directory: PathBuf,
}

impl LastGood {
    fn path(&self, user: &str) -> PathBuf {
        let name: String = digest(&SHA256, user.as_bytes())
            .as_ref()
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect();
        self.directory.join(format!("{name}.json"))
    }

    /// A malformed, oversized or catalog-invalid file is treated as absent.
    fn read(&self, user: &str) -> Option<Value> {
        let path = self.path(user);
        let meta = path.symlink_metadata().ok()?;
        if !meta.is_file() || meta.len() > MAX_BYTES {
            return None;
        }
        let raw: Value = serde_json::from_slice(&std::fs::read(path).ok()?).ok()?;
        catalog::parse(&raw).ok()?;
        Some(raw)
    }

    /// Temp file then rename, so a crash never leaves a torn copy. Best effort.
    fn write(&self, user: &str, raw: &Value) {
        let Ok(bytes) = serde_json::to_vec(raw) else {
            return;
        };
        if bytes.len() as u64 > MAX_BYTES || std::fs::create_dir_all(&self.directory).is_err() {
            return;
        }
        let path = self.path(user);
        let temp = path.with_extension(format!("tmp-{}", uuid::Uuid::new_v4().simple()));
        if std::fs::write(&temp, bytes).is_err() || std::fs::rename(&temp, &path).is_err() {
            let _ = std::fs::remove_file(&temp);
        }
    }
}

/// The model an explicit canvas would use: its saved image model when the catalog still offers
/// it, else the catalog default. Null when neither is usable.
pub(crate) fn canvas_default(raw: &Value, saved: &catalog::Saved) -> Value {
    let Ok(parsed) = catalog::parse(raw) else {
        return Value::Null;
    };
    let offered = |model: &str| parsed.models.iter().any(|item| item.reference == model);
    saved
        .model
        .as_deref()
        .filter(|model| offered(model))
        .or(Some(parsed.default.as_str()).filter(|model| offered(model)))
        .map_or(Value::Null, |model| Value::String(model.to_owned()))
}

fn account_failure(error: &ServiceError) -> bool {
    matches!(
        error.code.as_str(),
        "signed_out" | "account_changed" | "auth_logout_pending"
    )
}

/// Fresh copy (unless `force_refresh` is set), else a new read (cached and kept as last-good),
/// else the last-good copy when the read fails for a reason other than the account.
pub(crate) async fn resolve_with_refresh(
    cache: &PickerCache,
    last: &LastGood,
    user: &str,
    now: Instant,
    force_refresh: bool,
    fetch: impl Future<Output = Result<Value, ServiceError>>,
) -> Result<Value, ServiceError> {
    if !force_refresh {
        if let Some(raw) = cache.fresh(user, now) {
            return Ok(raw);
        }
    }
    match fetch.await {
        Ok(raw) => {
            cache.put(user, now, &raw);
            last.write(user, &raw);
            Ok(raw)
        }
        Err(error) if account_failure(&error) => Err(error),
        Err(error) => last.read(user).ok_or(error),
    }
}

#[cfg(test)]
pub(crate) async fn resolve(
    cache: &PickerCache,
    last: &LastGood,
    user: &str,
    now: Instant,
    fetch: impl Future<Output = Result<Value, ServiceError>>,
) -> Result<Value, ServiceError> {
    resolve_with_refresh(cache, last, user, now, false, fetch).await
}

/// The picker's catalog for the verified user. `epoch` fences the account like every scoped read.
pub(crate) async fn catalog_for_picker(
    state: &std::sync::Arc<crate::studio::state::StudioState>,
    epoch: u64,
    deadline: crate::studio::deadline::Deadline,
) -> Result<Value, ServiceError> {
    catalog_for_picker_refresh(state, epoch, deadline, false).await
}

/// Like `catalog_for_picker`, bypassing the 10-minute in-memory cache when `force_refresh` is true.
pub(crate) async fn catalog_for_picker_refresh(
    state: &std::sync::Arc<crate::studio::state::StudioState>,
    epoch: u64,
    deadline: crate::studio::deadline::Deadline,
    force_refresh: bool,
) -> Result<Value, ServiceError> {
    use tauri::Manager;
    let user = state
        .auth
        .verified_principal_parts()
        .map(|parts| parts.0)
        .ok_or_else(|| ServiceError::new("signed_out", "Sign in to continue.", false))?;
    let directory = state
        .app
        .path()
        .app_data_dir()
        .map_err(|_| crate::studio::host::errors::unavailable())?
        .join("studio/image-models");
    let last = LastGood { directory };
    let fetch = async { Ok(catalog::load(state, epoch, deadline).await?.raw) };
    resolve_with_refresh(
        &state.generations.picker,
        &last,
        &user,
        Instant::now(),
        force_refresh,
        fetch,
    )
    .await
}
