//! Versioned Clerk restoration credential, scoped to the build and Clerk instance.
use exec_daemon::accounts::private_file::{PrivateDirectory, PrivateFileError};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::time::Duration;

const RECORD: &str = "clerk-client.json";
const MAX_BYTES: usize = 72 * 1024;
/// More than this many Clerk instance directories is never a real install; the hint stops looking.
const MAX_INSTANCES: usize = 16;

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Credential {
    version: u8,
    clerk_host: String,
    token: Option<String>,
    saved_at: i64,
}

pub(super) struct ClientFile {
    directory: PathBuf,
    host: String,
}

impl ClientFile {
    pub(super) fn new(root: &Path, host: &str) -> Self {
        Self {
            directory: root.join(format!("{:x}", Sha256::digest(host.as_bytes()))),
            host: host.to_string(),
        }
    }

    fn directory(&self) -> Result<PrivateDirectory, PrivateFileError> {
        PrivateDirectory::open(&self.directory)
    }

    pub(super) fn read(&self) -> Result<Option<String>, String> {
        let directory = self.directory().map_err(read_error)?;
        let _guard = directory
            .lock("client.lock", Duration::from_secs(1))
            .map_err(read_error)?;
        let Some(bytes) = directory.read(RECORD, MAX_BYTES).map_err(read_error)? else {
            return Ok(None);
        };
        let record: Credential =
            serde_json::from_slice(&bytes).map_err(|_| "auth_storage_invalid".to_string())?;
        if record.version != 1 || record.clerk_host != self.host || record.saved_at < 0 {
            return Err("auth_storage_invalid".into());
        }
        if let Some(token) = &record.token {
            super::client_commands::validate_client_token_input(
                super::client_commands::CLERK_CLIENT_TOKEN_KEY,
                Some(token),
            )
            .map_err(|_| "auth_storage_invalid".to_string())?;
        }
        Ok(record.token)
    }

    pub(super) fn write(&self, token: Option<&str>) -> Result<(), String> {
        let directory = self
            .directory()
            .map_err(|_| "auth_storage_save".to_string())?;
        let _guard = directory
            .lock("client.lock", Duration::from_secs(1))
            .map_err(|_| "auth_storage_save".to_string())?;
        let bytes = serde_json::to_vec(&Credential {
            version: 1,
            clerk_host: self.host.clone(),
            token: token.map(str::to_string),
            saved_at: chrono::Utc::now().timestamp(),
        })
        .map_err(|_| "auth_storage_save".to_string())?;
        directory
            .write(RECORD, &bytes, MAX_BYTES)
            .map_err(|_| "auth_storage_save".to_string())
    }

    pub(super) fn clear(&self) -> Result<(), String> {
        let directory = self
            .directory()
            .map_err(|_| "auth_storage_delete".to_string())?;
        let _guard = directory
            .lock("client.lock", Duration::from_secs(1))
            .map_err(|_| "auth_storage_delete".to_string())?;
        // A durable inactive record survives interruption before unlink. Only
        // explicit cleanup can replace an unsafe leaf; automatic saves cannot.
        let bytes = serde_json::to_vec(&Credential {
            version: 1,
            clerk_host: self.host.clone(),
            token: None,
            saved_at: chrono::Utc::now().timestamp(),
        })
        .map_err(|_| "auth_storage_delete".to_string())?;
        directory
            .reset_write(RECORD, &bytes, MAX_BYTES)
            .map_err(|_| "auth_storage_delete".to_string())?;
        directory
            .reset_delete(RECORD)
            .map_err(|_| "auth_storage_delete".to_string())
    }
}

/// Advisory returning-user hint: some Clerk instance directory holds a restoration record.
/// It reads no content, follows no links and grants nothing; the Console still reconciles with Clerk.
pub(super) fn has_record(root: &Path) -> bool {
    let Ok(entries) = std::fs::read_dir(root) else {
        return false;
    };
    entries
        .take(MAX_INSTANCES)
        .filter_map(Result::ok)
        .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_dir()))
        .any(|entry| {
            std::fs::symlink_metadata(entry.path().join(RECORD))
                .is_ok_and(|meta| meta.is_file() && meta.len() > 0)
        })
}

fn read_error(error: PrivateFileError) -> String {
    match error {
        PrivateFileError::Invalid => "auth_storage_invalid",
        PrivateFileError::Unavailable => "auth_storage_read",
    }
    .into()
}
