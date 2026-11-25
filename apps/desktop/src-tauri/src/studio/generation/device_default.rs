//! Per-device default media models (Settings > Generation, SL10).
//! Image keeps `image-default.json` for seamless backwards compatibility; non-image kinds
//! (`music`, `voice`, `sfx`, `transcribe`) persist in `media-defaults.json`.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use exec_domain::reliability::ServiceError;
use serde_json::{json, Map, Value};

use super::catalog;
use crate::studio::deadline::Deadline;
use crate::studio::state::StudioState;

const FILE: &str = "image-default.json";
const MEDIA_FILE: &str = "media-defaults.json";
const MAX_BYTES: u64 = 4096;

pub(crate) fn directory(state: &StudioState) -> Option<PathBuf> {
    use tauri::Manager;
    state
        .app
        .path()
        .app_data_dir()
        .ok()
        .map(|dir| dir.join("studio"))
}

fn valid(model: &str) -> bool {
    (1..=256).contains(&model.encode_utf16().count())
}

pub(crate) fn read(directory: &Path) -> Option<String> {
    read_kind(directory, "image")
}

pub(crate) fn read_kind(directory: &Path, kind: &str) -> Option<String> {
    if !catalog::valid_catalog_kind(kind) {
        return None;
    }
    if kind == "image" {
        let path = directory.join(FILE);
        let meta = path.symlink_metadata().ok()?;
        if !meta.is_file() || meta.len() > MAX_BYTES {
            return None;
        }
        let value: Value = serde_json::from_slice(&std::fs::read(path).ok()?).ok()?;
        return value
            .get("model")?
            .as_str()
            .filter(|model| valid(model))
            .map(str::to_owned);
    }
    let path = directory.join(MEDIA_FILE);
    let meta = path.symlink_metadata().ok()?;
    if !meta.is_file() || meta.len() > MAX_BYTES {
        return None;
    }
    let value: Value = serde_json::from_slice(&std::fs::read(path).ok()?).ok()?;
    value
        .get(kind)?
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

fn not_offered(kind: &str) -> ServiceError {
    let label = match kind {
        "music" => "music",
        "voice" => "voice",
        "sfx" => "sound effect",
        "transcribe" => "caption",
        _ => "image",
    };
    ServiceError::new(
        "model_not_allowed",
        format!("That {label} model is not available."),
        false,
    )
}

pub(crate) fn write(directory: &Path, model: Option<&str>) -> Result<(), ServiceError> {
    write_kind(directory, "image", model)
}

pub(crate) fn write_kind(
    directory: &Path,
    kind: &str,
    model: Option<&str>,
) -> Result<(), ServiceError> {
    if !catalog::valid_catalog_kind(kind) {
        return Err(crate::studio::host::errors::invalid());
    }
    if kind == "image" {
        let path = directory.join(FILE);
        let Some(model) = model else {
            return match std::fs::remove_file(&path) {
                Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(unsaved()),
                _ => Ok(()),
            };
        };
        if !valid(model) {
            return Err(not_offered(kind));
        }
        let bytes = serde_json::to_vec(&json!({ "model": model })).map_err(|_| unsaved())?;
        return atomic_write(directory, &path, &bytes);
    }
    let path = directory.join(MEDIA_FILE);
    let mut map: Map<String, Value> = path
        .symlink_metadata()
        .ok()
        .filter(|m| m.is_file() && m.len() <= MAX_BYTES)
        .and_then(|_| std::fs::read(&path).ok())
        .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default();
    match model {
        Some(m) => {
            if !valid(m) {
                return Err(not_offered(kind));
            }
            map.insert(kind.to_owned(), Value::String(m.to_owned()));
        }
        None => {
            map.remove(kind);
        }
    }
    if map.is_empty() {
        return match std::fs::remove_file(&path) {
            Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(unsaved()),
            _ => Ok(()),
        };
    }
    let bytes = serde_json::to_vec(&Value::Object(map)).map_err(|_| unsaved())?;
    atomic_write(directory, &path, &bytes)
}

fn atomic_write(directory: &Path, path: &Path, bytes: &[u8]) -> Result<(), ServiceError> {
    std::fs::create_dir_all(directory).map_err(|_| unsaved())?;
    let temp = path.with_extension(format!("tmp-{}", uuid::Uuid::new_v4().simple()));
    if std::fs::write(&temp, bytes).is_err() || std::fs::rename(&temp, path).is_err() {
        let _ = std::fs::remove_file(&temp);
        return Err(unsaved());
    }
    Ok(())
}

pub(crate) fn offered(raw: &Value, model: &str) -> bool {
    catalog::parse(raw).is_ok_and(|parsed| parsed.models.iter().any(|item| item.reference == model))
}

pub(crate) async fn set(
    state: &Arc<StudioState>,
    model: Option<String>,
    epoch: u64,
    deadline: Deadline,
) -> Result<Option<String>, ServiceError> {
    set_kind(state, "image", model, epoch, deadline).await
}

pub(crate) async fn set_kind(
    state: &Arc<StudioState>,
    kind: &str,
    model: Option<String>,
    epoch: u64,
    deadline: Deadline,
) -> Result<Option<String>, ServiceError> {
    if !catalog::valid_catalog_kind(kind) {
        return Err(crate::studio::host::errors::invalid());
    }
    if let Some(model) = &model {
        let raw =
            super::picker::catalog_for_kind_picker_refresh(state, kind, epoch, deadline, false)
                .await?;
        if !offered(&raw, model) {
            return Err(not_offered(kind));
        }
    }
    let directory = directory(state).ok_or_else(unsaved)?;
    write_kind(&directory, kind, model.as_deref())?;
    Ok(model)
}

#[cfg(test)]
#[path = "device_default_tests.rs"]
mod tests;
