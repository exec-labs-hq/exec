//! The per-device default image model (Settings > Generation). It is a preference of this machine, not of an
//! account: it only seeds the saved model of a canvas when that canvas is created, so a project's own saved
//! model keeps winning afterwards. A missing, malformed or oversized file reads as no preference.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use exec_domain::reliability::ServiceError;
use serde_json::{json, Value};

use super::catalog;
use crate::studio::deadline::Deadline;
use crate::studio::state::StudioState;

const FILE: &str = "image-default.json";
const MAX_BYTES: u64 = 4096;

/// Beside the picker's last-good catalogs; `None` when the platform gives no app data folder.
pub(crate) fn directory(state: &StudioState) -> Option<PathBuf> {
    use tauri::Manager;
    state
        .app
        .path()
        .app_data_dir()
        .ok()
        .map(|dir| dir.join("studio"))
}

/// 1..=256 UTF-16 units, the Host `text` bound, so a stored value can always reach `project.create`.
fn valid(model: &str) -> bool {
    (1..=256).contains(&model.encode_utf16().count())
}

pub(crate) fn read(directory: &Path) -> Option<String> {
    let path = directory.join(FILE);
    let meta = path.symlink_metadata().ok()?;
    if !meta.is_file() || meta.len() > MAX_BYTES {
        return None;
    }
    let value: Value = serde_json::from_slice(&std::fs::read(path).ok()?).ok()?;
    value
        .get("model")?
        .as_str()
        .filter(|model| valid(model))
        .map(str::to_owned)
}

fn unsaved() -> ServiceError {
    ServiceError::new(
        "unavailable",
        "Couldn't save the default model. Try again.",
        true,
    )
}

/// `None` clears the preference. Temp file then rename, so a crash never leaves a torn file.
pub(crate) fn write(directory: &Path, model: Option<&str>) -> Result<(), ServiceError> {
    let path = directory.join(FILE);
    let Some(model) = model else {
        return match std::fs::remove_file(&path) {
            Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(unsaved()),
            _ => Ok(()),
        };
    };
    if !valid(model) {
        return Err(not_offered());
    }
    let bytes = serde_json::to_vec(&json!({ "model": model })).map_err(|_| unsaved())?;
    std::fs::create_dir_all(directory).map_err(|_| unsaved())?;
    let temp = path.with_extension(format!("tmp-{}", uuid::Uuid::new_v4().simple()));
    if std::fs::write(&temp, bytes).is_err() || std::fs::rename(&temp, &path).is_err() {
        let _ = std::fs::remove_file(&temp);
        return Err(unsaved());
    }
    Ok(())
}

fn not_offered() -> ServiceError {
    ServiceError::new(
        "model_not_allowed",
        "That image model is not available.",
        false,
    )
}

/// Whether the picker catalog lists `model`; a malformed catalog offers nothing.
pub(crate) fn offered(raw: &Value, model: &str) -> bool {
    catalog::parse(raw).is_ok_and(|parsed| parsed.models.iter().any(|item| item.reference == model))
}

/// Saves a model the catalog offers, or clears the preference with `None`. Returns what is now saved.
pub(crate) async fn set(
    state: &Arc<StudioState>,
    model: Option<String>,
    epoch: u64,
    deadline: Deadline,
) -> Result<Option<String>, ServiceError> {
    if let Some(model) = &model {
        let raw = super::catalog_for_picker(state, epoch, deadline).await?;
        if !offered(&raw, model) {
            return Err(not_offered());
        }
    }
    let directory = directory(state).ok_or_else(unsaved)?;
    write(&directory, model.as_deref())?;
    Ok(model)
}

#[cfg(test)]
#[path = "device_default_tests.rs"]
mod tests;
