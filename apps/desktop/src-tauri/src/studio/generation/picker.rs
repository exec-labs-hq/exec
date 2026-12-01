//! The model picker's catalog (contracts 13.8, SL10): a 10-minute in-memory copy per verified
//! user and media kind, plus a last-good copy in app data for offline use. A purchase always
//! validates against a fresh catalog read in `begin`, so an offline list never authorizes one.

use std::collections::BTreeMap;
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
const MAX_CACHE_ENTRIES: usize = 32;

struct Entry {
    at: Instant,
    raw: Value,
}

#[derive(Default)]
pub(crate) struct PickerCache {
    entries: Mutex<BTreeMap<(String, String), Entry>>,
}

impl PickerCache {
    fn fresh(&self, user: &str, kind: &str, now: Instant) -> Option<Value> {
        let guard = self.entries.lock().unwrap_or_else(|p| p.into_inner());
        guard
            .get(&(user.to_owned(), kind.to_owned()))
            .filter(|entry| now.saturating_duration_since(entry.at) < TTL)
            .map(|entry| entry.raw.clone())
    }

    fn put(&self, user: &str, kind: &str, now: Instant, raw: &Value) {
        let mut guard = self.entries.lock().unwrap_or_else(|p| p.into_inner());
        let key = (user.to_owned(), kind.to_owned());
        if !guard.contains_key(&key) && guard.len() >= MAX_CACHE_ENTRIES {
            if let Some(oldest) = guard
                .iter()
                .min_by_key(|(_, entry)| entry.at)
                .map(|(k, _)| k.clone())
            {
                guard.remove(&oldest);
            }
        }
        guard.insert(
            key,
            Entry {
                at: now,
                raw: raw.clone(),
            },
        );
    }
}

/// One file per verified user inside the kind's directory, named by SHA-256 digest.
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

/// The model an explicit canvas would use: its saved model when the catalog still offers it,
/// else the catalog default. Null when neither is usable.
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

pub(crate) async fn resolve_kind_with_refresh(
    cache: &PickerCache,
    last: &LastGood,
    user: &str,
    kind: &str,
    now: Instant,
    force_refresh: bool,
    fetch: impl Future<Output = Result<Value, ServiceError>>,
) -> Result<Value, ServiceError> {
    if !force_refresh {
        if let Some(raw) = cache.fresh(user, kind, now) {
            return Ok(raw);
        }
    }
    match fetch.await {
        Ok(raw) => {
            cache.put(user, kind, now, &raw);
            last.write(user, &raw);
            Ok(raw)
        }
        Err(error) if account_failure(&error) => Err(error),
        Err(error) => last.read(user).ok_or(error),
    }
}

pub(crate) async fn resolve_with_refresh(
    cache: &PickerCache,
    last: &LastGood,
    user: &str,
    now: Instant,
    force_refresh: bool,
    fetch: impl Future<Output = Result<Value, ServiceError>>,
) -> Result<Value, ServiceError> {
    resolve_kind_with_refresh(cache, last, user, "image", now, force_refresh, fetch).await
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

pub(crate) async fn catalog_for_picker(
    state: &std::sync::Arc<crate::studio::state::StudioState>,
    epoch: u64,
    deadline: crate::studio::deadline::Deadline,
) -> Result<Value, ServiceError> {
    catalog_for_kind_picker_refresh(state, "image", epoch, deadline, false).await
}

pub(crate) async fn catalog_for_picker_refresh(
    state: &std::sync::Arc<crate::studio::state::StudioState>,
    epoch: u64,
    deadline: crate::studio::deadline::Deadline,
    force_refresh: bool,
) -> Result<Value, ServiceError> {
    catalog_for_kind_picker_refresh(state, "image", epoch, deadline, force_refresh).await
}

pub(crate) async fn catalog_for_kind_picker_refresh(
    state: &std::sync::Arc<crate::studio::state::StudioState>,
    kind: &str,
    epoch: u64,
    deadline: crate::studio::deadline::Deadline,
    force_refresh: bool,
) -> Result<Value, ServiceError> {
    use tauri::Manager;
    if !catalog::valid_catalog_kind(kind) {
        return Err(crate::studio::host::errors::invalid());
    }
    let user = state
        .auth
        .verified_user_id()
        .ok_or_else(|| ServiceError::new("signed_out", "Sign in to continue.", false))?;
    if crate::oss::is_openrouter_unconfigured(&state.app) {
        return Err(crate::oss::generation_not_configured_for_kind(kind));
    }
    let base = state
        .app
        .path()
        .app_data_dir()
        .map_err(|_| crate::studio::host::errors::unavailable())?;
    let directory = if kind == "image" {
        base.join("studio/image-models")
    } else {
        base.join("studio/media-models").join(kind)
    };
    let last = LastGood { directory };
    let fetch = async { Ok(catalog::load_kind(state, kind, epoch, deadline).await?.raw) };
    resolve_kind_with_refresh(
        &state.generations.picker,
        &last,
        &user,
        kind,
        Instant::now(),
        force_refresh,
        fetch,
    )
    .await
}
