//! Bounded Artifact file reads and atomic writes beneath its trusted root.

use std::io;
use std::path::Path;

use exec_domain::fs::{scoped_write, try_pin_regular_file, PinnedFile};
use exec_mcp_protocol::tool::{ErrorCode, ToolError};

pub(super) const MAX_MANIFEST_BYTES: u64 = 5 * 1024 * 1024;

pub(super) fn relative<'a>(root: &Path, path: &'a Path) -> Result<&'a Path, ToolError> {
    path.strip_prefix(root).map_err(|_| invalid_path())
}

pub(super) fn read(root: &Path, path: &Path, limit: u64) -> Result<Vec<u8>, ToolError> {
    let file = try_pin_regular_file(root, relative(root, path)?).map_err(|_| invalid_path())?;
    read_pinned(file, limit)
}

pub(super) fn read_optional_json<T: serde::de::DeserializeOwned>(
    root: &Path,
    path: &Path,
) -> Result<Option<T>, ToolError> {
    match try_pin_regular_file(root, relative(root, path)?) {
        Ok(file) => serde_json::from_slice(&read_pinned(file, MAX_MANIFEST_BYTES)?)
            .map(Some)
            .map_err(|_| invalid_path()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(_) => Err(invalid_path()),
    }
}

fn read_pinned(mut file: PinnedFile, limit: u64) -> Result<Vec<u8>, ToolError> {
    let mut bytes = Vec::new();
    file.copy_bounded(limit, &mut bytes).map_err(|error| {
        if error.kind() == io::ErrorKind::FileTooLarge {
            ToolError::new(
                ErrorCode::InvalidArguments,
                "Artifact exceeds its file or total size limit.",
            )
        } else {
            invalid_path()
        }
    })?;
    Ok(bytes)
}

pub(super) fn write(root: &Path, path: &Path, bytes: &[u8]) -> Result<(), ToolError> {
    scoped_write(root, relative(root, path)?, bytes).map_err(|_| invalid_path())
}

pub(super) fn write_json<T: serde::Serialize>(
    root: &Path,
    path: &Path,
    value: &T,
) -> Result<(), ToolError> {
    write(root, path, &encode_json(value)?)
}

pub(super) fn encode_json<T: serde::Serialize>(value: &T) -> Result<Vec<u8>, ToolError> {
    let bytes = serde_json::to_vec_pretty(value)
        .map_err(|_| ToolError::new(ErrorCode::Internal, "Could not serialize the artifact."))?;
    if bytes.len() as u64 > MAX_MANIFEST_BYTES {
        return Err(ToolError::new(
            ErrorCode::InvalidArguments,
            "Artifact metadata is too large.",
        ));
    }
    Ok(bytes)
}

pub(super) fn invalid_path() -> ToolError {
    ToolError::new(
        ErrorCode::ToolFailed,
        "Could not access a regular file in the artifact.",
    )
}
