//! Durable `<data_root>/oss-providers.json` secret store (`0600`, atomic temp-file + rename).

use std::fs;
use std::io::{self, Write};
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};

use serde::{Deserialize, Serialize};

use super::OssProviderSource;
use crate::reliability::ServiceError;

pub const FILE_NAME: &str = "oss-providers.json";
const MAX_FILE_BYTES: u64 = 64 * 1024;
pub const MAX_API_KEY_LEN: usize = 512;

static TMP_COUNTER: AtomicU64 = AtomicU64::new(1);

const fn default_version() -> u32 {
    1
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "state", rename_all = "lowercase")]
pub enum ProviderSecretState {
    Set { api_key: String },
    Cleared,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct OssProvidersRecord {
    #[serde(default = "default_version")]
    pub version: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub gemini: Option<ProviderSecretState>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub openrouter: Option<ProviderSecretState>,
}

impl Default for OssProvidersRecord {
    fn default() -> Self {
        Self {
            version: default_version(),
            gemini: None,
            openrouter: None,
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub enum OptionalField<T> {
    #[default]
    Omitted,
    Null,
    Value(T),
}

impl<'de, T: Deserialize<'de>> Deserialize<'de> for OptionalField<T> {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: serde::Deserializer<'de>,
    {
        match Option::<T>::deserialize(deserializer)? {
            None => Ok(Self::Null),
            Some(value) => Ok(Self::Value(value)),
        }
    }
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OssProvidersPatch {
    #[serde(default)]
    pub gemini_api_key: OptionalField<String>,
    #[serde(default)]
    pub openrouter_api_key: OptionalField<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PatchTransition {
    Unchanged,
    Update(ProviderSecretState),
}

pub fn invalid_api_key_error() -> ServiceError {
    ServiceError::new(
        "invalid_api_key",
        "Enter an API key of up to 512 bytes without line breaks or other control characters.",
        false,
    )
}

pub fn parse_patch_field(field: &OptionalField<String>) -> Result<PatchTransition, ServiceError> {
    match field {
        OptionalField::Omitted => Ok(PatchTransition::Unchanged),
        OptionalField::Null => Ok(PatchTransition::Update(ProviderSecretState::Cleared)),
        OptionalField::Value(raw) => {
            let trimmed = normalize_key(raw).ok_or_else(invalid_api_key_error)?;
            if trimmed.is_empty() {
                return Ok(PatchTransition::Update(ProviderSecretState::Cleared));
            }
            Ok(PatchTransition::Update(ProviderSecretState::Set {
                api_key: trimmed.to_owned(),
            }))
        }
    }
}

/// Match the local API's byte budget and Unicode control validation after trimming.
/// Raw line breaks and NUL stay forbidden even when trim would remove them.
pub(super) fn normalize_key(raw: &str) -> Option<&str> {
    if raw.contains(['\r', '\n', '\0']) {
        return None;
    }
    let trimmed = raw.trim();
    (trimmed.len() <= MAX_API_KEY_LEN && !trimmed.chars().any(char::is_control)).then_some(trimmed)
}

fn clean_secret(raw: &str) -> Option<String> {
    normalize_key(raw)
        .filter(|key| !key.is_empty())
        .map(str::to_owned)
}

pub fn resolve_gemini_env(var: impl Fn(&str) -> Option<String>) -> Option<String> {
    ["GOOGLE_GEMINI_API_KEY", "GEMINI_API_KEY", "GOOGLE_API_KEY"]
        .into_iter()
        .find_map(|key| var(key).and_then(|value| clean_secret(&value)))
}

pub fn resolve_openrouter_env(var: impl Fn(&str) -> Option<String>) -> Option<String> {
    var("OPENROUTER_API_KEY").and_then(|value| clean_secret(&value))
}

pub fn resolve_entry(
    entry: Option<&ProviderSecretState>,
    startup_env: Option<&str>,
) -> (Option<String>, OssProviderSource) {
    match entry {
        Some(ProviderSecretState::Set { api_key }) => {
            (Some(api_key.clone()), OssProviderSource::Saved)
        }
        Some(ProviderSecretState::Cleared) => (None, OssProviderSource::None),
        None => match startup_env {
            Some(env_key) => (Some(env_key.to_owned()), OssProviderSource::Env),
            None => (None, OssProviderSource::None),
        },
    }
}

pub fn load(path: &Path) -> OssProvidersRecord {
    match read_validated(path) {
        Ok(record) => record,
        Err(error) if error.kind() == io::ErrorKind::NotFound => OssProvidersRecord::default(),
        Err(error) => {
            tracing::warn!(
                target: "oss",
                kind = ?error.kind(),
                "oss-providers.json is unreadable or invalid; using defaults"
            );
            // Only a file that is not a JSON object at all is quarantined; per-entry problems never get here.
            if error.kind() == io::ErrorKind::InvalidData {
                let _ = fs::rename(path, path.with_extension("json.corrupt"));
            }
            OssProvidersRecord::default()
        }
    }
}

/// Validates one provider entry on its own. A malformed entry (wrong shape, oversized or control
/// characters in the key) becomes `None` for that provider only, so a bad key never discards the
/// sibling's `Set` or `Cleared` state, and a cleared key is not resurrected from the environment
/// because of an unrelated problem.
fn sanitize_entry(provider: &str, raw: Option<serde_json::Value>) -> Option<ProviderSecretState> {
    let value = raw.filter(|value| !value.is_null())?;
    let parsed: ProviderSecretState = match serde_json::from_value(value) {
        Ok(parsed) => parsed,
        Err(_) => {
            tracing::warn!(target: "oss", provider, reason = "malformed_entry", "ignoring stored provider entry");
            return None;
        }
    };
    match parsed {
        ProviderSecretState::Cleared => Some(ProviderSecretState::Cleared),
        ProviderSecretState::Set { api_key } => match clean_secret(&api_key) {
            Some(api_key) => Some(ProviderSecretState::Set { api_key }),
            None => {
                tracing::warn!(target: "oss", provider, reason = "invalid_key", "ignoring stored provider entry");
                None
            }
        },
    }
}

fn read_validated(path: &Path) -> io::Result<OssProvidersRecord> {
    let meta = fs::symlink_metadata(path)?;
    if !meta.file_type().is_file() || meta.len() > MAX_FILE_BYTES {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "not a bounded regular file",
        ));
    }
    let bytes = fs::read(path)?;
    let serde_json::Value::Object(mut fields) = serde_json::from_slice(&bytes)
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "malformed json"))?
    else {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "not an object"));
    };
    Ok(OssProvidersRecord {
        version: default_version(),
        gemini: sanitize_entry("gemini", fields.remove("gemini")),
        openrouter: sanitize_entry("openrouter", fields.remove("openrouter")),
    })
}

pub fn save(path: &Path, record: &OssProvidersRecord) -> io::Result<()> {
    let normalized = OssProvidersRecord {
        version: default_version(),
        ..record.clone()
    };
    let mut bytes = serde_json::to_vec_pretty(&normalized)
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "not serializable"))?;
    bytes.push(b'\n');
    write_private_atomic(path, &bytes)
}

pub fn write_private_atomic(path: &Path, bytes: &[u8]) -> io::Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let seq = TMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let base_name = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("oss.json");
    let staging = path.with_file_name(format!(".{base_name}.{}.{seq}.tmp", std::process::id()));
    let mut options = fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let write_outcome = (|| -> io::Result<()> {
        let mut file = options.open(&staging)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            file.set_permissions(fs::Permissions::from_mode(0o600))?;
        }
        file.write_all(bytes)?;
        file.sync_all()?;
        Ok(())
    })();
    if let Err(error) = write_outcome {
        let _ = fs::remove_file(&staging);
        return Err(error);
    }
    fs::rename(&staging, path).inspect_err(|_| {
        let _ = fs::remove_file(&staging);
    })?;
    if let Some(parent) = path.parent() {
        if let Ok(dir) = fs::File::open(parent) {
            let _ = dir.sync_all();
        }
    }
    Ok(())
}
