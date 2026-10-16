//! One unique, portable destination per version file, validated before publication.
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

use exec_domain::reliability::ServiceError;
use unicode_normalization::UnicodeNormalization;

use super::commit::canonical;
use super::files::{
    directory, invalid, unavailable, validate_rel_path, write_checked_file, MAX_FILES,
    MAX_FILE_BYTES,
};

pub(super) type CheckedWrite<'a> = (String, PathBuf, &'a str);

pub(super) fn checked_writes(
    files: &BTreeMap<String, String>,
) -> Result<Vec<CheckedWrite<'_>>, ServiceError> {
    if files.len() > MAX_FILES {
        return Err(invalid("Provide at most 64 files per change."));
    }
    let mut checked = Vec::with_capacity(files.len());
    let mut seen = BTreeSet::new();
    for (name, content) in files {
        let rel = validate_rel_path(name)?;
        if content.len() > MAX_FILE_BYTES {
            return Err(invalid("Artifact file exceeds the 2 MiB limit."));
        }
        let name = canonical(&rel);
        if !seen.insert(name.clone()) {
            return Err(invalid(
                "Artifact file paths must have unique destinations.",
            ));
        }
        checked.push((name, rel, content.as_str()));
    }
    Ok(checked)
}

pub(super) fn checked_deletes(
    names: &[String],
    writes: &[CheckedWrite<'_>],
) -> Result<Vec<(String, PathBuf)>, ServiceError> {
    let mut checked = Vec::with_capacity(names.len());
    for name in names {
        let rel = validate_rel_path(name)?;
        let clean = canonical(&rel);
        if writes.iter().any(|(written, _, _)| *written == clean) {
            return Err(invalid(
                "A file cannot be written and deleted in the same change.",
            ));
        }
        checked.push((clean, rel));
    }
    Ok(checked)
}

/// Keep the same spelling for every shared directory and file across old and next layouts.
/// This conservative portable rule also prevents aliases when a repository changes volumes.
pub(super) fn validate_spellings(previous: &[String], next: &[String]) -> Result<(), ServiceError> {
    let mut spellings = BTreeMap::new();
    for name in previous.iter().chain(next) {
        let rel = validate_rel_path(name)?;
        if canonical(&rel) != *name {
            return Err(invalid("Stored artifact paths must be normalized."));
        }
        let mut prefix = PathBuf::new();
        for part in rel.components() {
            prefix.push(part);
            let spelling = canonical(&prefix);
            let key: String = spelling.nfc().flat_map(char::to_lowercase).nfc().collect();
            if spellings.get(&key).is_some_and(|prior| prior != &spelling) {
                return Err(invalid(
                    "Artifact paths cannot differ only in case or Unicode spelling.",
                ));
            }
            spellings.insert(key, spelling);
        }
    }
    Ok(())
}

/// The stage is private and empty. Exclusive creation catches additional aliases defined by
/// the actual filesystem before any immutable version or live content can be published.
pub(super) fn write_unique_stage_file(
    root: &Path,
    rel: &Path,
    bytes: &[u8],
) -> Result<(), ServiceError> {
    if let Some(parent) = rel.parent() {
        directory(&root.join(parent), true)?;
    }
    std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(root.join(rel))
        .map_err(|error| {
            if error.kind() == std::io::ErrorKind::AlreadyExists {
                invalid("Artifact file paths must have unique destinations.")
            } else {
                unavailable()
            }
        })?;
    write_checked_file(root, rel, bytes)
}
