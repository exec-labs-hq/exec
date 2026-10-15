use std::path::Path;
use std::sync::atomic::Ordering;
use std::sync::Arc;

use exec_domain::reliability::ServiceError;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};

use super::{
    checked_file::CheckedFile,
    host::{errors, Connection},
    state::Project,
};

pub(super) const MAX_BYTES: usize = 128 * 1024 * 1024;
pub(super) const MAX_FRAME: usize = 4 * 1024 * 1024;

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Marker {
    pub(super) file: String,
    pub(super) project_id: String,
    pub(super) bytes: usize,
    pub(super) sha256: String,
}

pub(super) fn uuid_name(value: &str) -> bool {
    uuid::Uuid::parse_str(value)
        .is_ok_and(|id| id.get_version_num() == 4 && id.to_string() == value)
}

pub(super) fn require_project(
    project: &Arc<Project>,
    connection: &Arc<Connection>,
) -> Result<(), ServiceError> {
    if !connection.alive.load(Ordering::Acquire)
        || project.generation.load(Ordering::Acquire) != connection.generation
    {
        return Err(errors::unavailable());
    }
    Ok(())
}

pub(super) fn digest(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

pub(super) fn read(
    project: Arc<Project>,
    connection: Arc<Connection>,
    value: Value,
) -> Result<Value, ServiceError> {
    require_project(&project, &connection)?;
    let file = value
        .get("file")
        .and_then(Value::as_str)
        .filter(|file| uuid_name(file))
        .ok_or_else(errors::invalid)?;
    if value.get("projectId").and_then(Value::as_str) != Some(project.id.as_str()) {
        return Err(errors::invalid());
    }
    // Metadata-only admission grants cleanup, including malformed length/digest. No allocation yet.
    let admitted = CheckedFile::open(&project.blob_dir, Path::new(file), usize::MAX, None)?;
    let result = (|| {
        let marker: Marker = serde_json::from_value(value).map_err(|_| errors::invalid())?;
        if marker.bytes == 0
            || marker.bytes > MAX_BYTES
            || admitted.bytes() != marker.bytes as u64
            || marker.sha256.len() != 64
            || !marker
                .sha256
                .bytes()
                .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
        {
            return Err(errors::invalid());
        }
        let bytes = admitted.read(marker.bytes)?;
        if digest(&bytes) != marker.sha256 {
            return Err(errors::invalid());
        }
        let text = std::str::from_utf8(&bytes).map_err(|_| errors::invalid())?;
        let value = serde_json::from_str(text).map_err(|_| errors::invalid())?;
        require_project(&project, &connection)?;
        Ok(value)
    })();
    // A correlated response already transferred this file to the native reader.
    let cleanup = admitted.remove_owned();
    result.and_then(|value| cleanup.map(|()| value))
}
