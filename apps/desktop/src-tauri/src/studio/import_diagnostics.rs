//! Privacy-safe structured diagnostics and pre-read validation for image imports.
use std::path::Path;

use exec_domain::reliability::ServiceError;
use serde::Serialize;
use serde_json::Value;

use super::{
    checked_file::{CheckedFile, Identity},
    media_registry::{
        is_icloud_placeholder, MAX_DISPLAY_NAME_CHARS, MAX_FILE_BYTES, MAX_IMPORT_FILES,
        MAX_PATH_BYTES,
    },
    raster::{self, RasterError},
};

const MAGIC_PREFIX_BYTES: usize = 64;

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ImportIssue {
    pub(crate) code: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) file_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) bytes: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) media_kind: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) max_bytes: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) width: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) height: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) failed_count: Option<usize>,
}

pub(crate) struct ImportFailure {
    pub(crate) error: ServiceError,
    pub(crate) details: Option<Box<Value>>,
}

impl From<ServiceError> for ImportFailure {
    fn from(error: ServiceError) -> Self {
        Self {
            error,
            details: None,
        }
    }
}

impl From<ImportFailure> for (ServiceError, Option<Value>) {
    fn from(failure: ImportFailure) -> Self {
        (failure.error, failure.details.map(|details| *details))
    }
}

impl ImportIssue {
    pub(crate) fn from_raster(error: &RasterError, path: Option<&Path>) -> Self {
        let file_name = path.and_then(sanitize_file_name);
        match *error {
            RasterError::FileTooLarge { bytes } => Self {
                code: error.code(),
                file_name,
                bytes: Some(bytes),
                ..Self::default()
            },
            RasterError::DimensionsTooLarge { width, height } => Self {
                code: error.code(),
                file_name,
                width: Some(width),
                height: Some(height),
                ..Self::default()
            },
            RasterError::ConvertedTooLarge
            | RasterError::UnsupportedFormat
            | RasterError::CloudFileNotDownloaded
            | RasterError::UnreadableFile
            | RasterError::Busy
            | RasterError::Cancelled => Self {
                code: error.code(),
                file_name,
                ..Self::default()
            },
        }
    }

    pub(crate) fn unsupported_video_format(path: Option<&Path>) -> Self {
        Self {
            code: "unsupported_video_format",
            file_name: path.and_then(sanitize_file_name),
            media_kind: Some("video"),
            ..Self::default()
        }
    }

    pub(crate) fn audio_requires_editor(path: &Path) -> Self {
        Self {
            code: "audio_requires_editor",
            file_name: sanitize_file_name(path),
            media_kind: Some("audio"),
            ..Self::default()
        }
    }

    pub(crate) fn media_too_large(
        path: Option<&Path>,
        bytes: u64,
        kind: &'static str,
        max_bytes: u64,
    ) -> Self {
        Self {
            code: "file_too_large",
            file_name: path.and_then(sanitize_file_name),
            bytes: Some(bytes),
            media_kind: Some(kind),
            max_bytes: Some(max_bytes),
            ..Self::default()
        }
    }

    pub(crate) fn cloud_not_downloaded(path: Option<&Path>) -> Self {
        Self {
            code: "cloud_not_downloaded",
            file_name: path.and_then(sanitize_file_name),
            ..Self::default()
        }
    }

    pub(crate) fn unreadable_file(path: Option<&Path>) -> Self {
        Self {
            code: "unreadable_file",
            file_name: path.and_then(sanitize_file_name),
            ..Self::default()
        }
    }

    pub(crate) fn too_many_files(count: usize) -> ImportFailure {
        let issue = Self {
            code: "too_many_files",
            failed_count: Some(count),
            ..Self::default()
        };
        ImportFailure {
            error: ServiceError::new(
                "too_many_files",
                format!("You can import up to {MAX_IMPORT_FILES} images at once."),
                false,
            ),
            details: serde_json::to_value(issue).ok().map(Box::new),
        }
    }
}

pub(crate) fn batch_failure(first_error: RasterError, issues: &[ImportIssue]) -> ImportFailure {
    let mut detail = issues
        .first()
        .cloned()
        .unwrap_or_else(|| ImportIssue::from_raster(&first_error, None));
    if issues.len() > 1 {
        detail.failed_count = Some(issues.len());
    }
    ImportFailure {
        error: first_error.into_service_error(),
        details: serde_json::to_value(detail).ok().map(Box::new),
    }
}

pub(crate) fn batch_service_failure(
    first_error: ServiceError,
    issues: &[ImportIssue],
) -> ImportFailure {
    let mut detail = issues.first().cloned().unwrap_or_default();
    if issues.len() > 1 {
        detail.failed_count = Some(issues.len());
    }
    ImportFailure {
        error: first_error,
        details: serde_json::to_value(detail).ok().map(Box::new),
    }
}

fn is_unsafe_filename_char(ch: char) -> bool {
    ch.is_control()
        || ch == '/'
        || ch == '\\'
        || matches!(
            ch,
            '\u{200e}' | '\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}'
        )
}

/// Extracts only the basename, stripped of control/bidi characters and path separators, capped at 80 chars.
/// Paired with `safeFileName` in `apps/desktop/ui/features/studio/model/import-notice.ts`, which re-verifies
/// the exact invariants on the renderer side without mutating valid names (including `...` truncation).
pub(crate) fn sanitize_file_name(path: &Path) -> Option<String> {
    let raw = if is_icloud_placeholder(path) {
        let stem = path.file_stem()?.to_string_lossy();
        stem.strip_prefix('.').unwrap_or(&stem).to_owned()
    } else {
        path.file_name()?.to_string_lossy().into_owned()
    };
    let cleaned: String = raw
        .chars()
        .filter(|ch| !is_unsafe_filename_char(*ch))
        .collect();
    let trimmed = cleaned.trim();
    if trimmed.is_empty() || trimmed == "." || trimmed == ".." {
        return None;
    }
    if trimmed.chars().count() <= MAX_DISPLAY_NAME_CHARS {
        return Some(trimmed.to_owned());
    }
    let prefix: String = trimmed.chars().take(MAX_DISPLAY_NAME_CHARS - 3).collect();
    Some(format!("{prefix}..."))
}

/// Validates metadata and magic bytes before reading up to 100 MiB into RAM, canonicalizing parent
/// directories (e.g. macOS `/var/folders`) without following leaf symlinks.
pub(crate) fn read_selected_for_import(path: &Path) -> Result<Vec<u8>, RasterError> {
    if !path.is_absolute() || path.to_str().is_none_or(|s| s.len() > MAX_PATH_BYTES) {
        return Err(RasterError::UnreadableFile);
    }
    if is_icloud_placeholder(path) {
        return Err(RasterError::CloudFileNotDownloaded);
    }
    let metadata = path
        .symlink_metadata()
        .map_err(|_| RasterError::UnreadableFile)?;
    if metadata.file_type().is_symlink() {
        return Err(RasterError::UnreadableFile);
    }
    if metadata.file_type().is_dir() {
        return Err(RasterError::UnsupportedFormat);
    }
    if !metadata.file_type().is_file() {
        return Err(RasterError::UnreadableFile);
    }
    let len = metadata.len();
    if len == 0 {
        return Err(RasterError::UnreadableFile);
    }
    if len > MAX_FILE_BYTES as u64 {
        return Err(RasterError::FileTooLarge { bytes: len });
    }
    let expected = Identity::of(&metadata).map_err(|_| RasterError::UnreadableFile)?;
    let parent = path
        .parent()
        .ok_or(RasterError::UnreadableFile)?
        .canonicalize()
        .map_err(|_| RasterError::UnreadableFile)?;
    let name = path.file_name().ok_or(RasterError::UnreadableFile)?;
    let canonical_leaf = parent.join(name);
    let leaf_meta = canonical_leaf
        .symlink_metadata()
        .map_err(|_| RasterError::UnreadableFile)?;
    if leaf_meta.file_type().is_symlink()
        || !leaf_meta.is_file()
        || Identity::of(&leaf_meta).ok() != Some(expected)
    {
        return Err(RasterError::UnreadableFile);
    }
    let checked = CheckedFile::open(&parent, Path::new(name), MAX_FILE_BYTES, None)
        .map_err(|_| RasterError::UnreadableFile)?;
    let prefix = checked
        .read_prefix(MAGIC_PREFIX_BYTES)
        .map_err(|_| RasterError::UnreadableFile)?;
    if !raster::has_supported_image_magic(&prefix) {
        return Err(RasterError::UnsupportedFormat);
    }
    checked.read(MAX_FILE_BYTES).map_err(|error| {
        if error.code == "too_large" {
            RasterError::FileTooLarge {
                bytes: len.max(MAX_FILE_BYTES as u64 + 1),
            }
        } else {
            RasterError::UnreadableFile
        }
    })
}

#[cfg(test)]
mod tests;
