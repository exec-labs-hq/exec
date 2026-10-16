//! Pure validation of artifact titles, folder names, and relative file paths.
use std::path::{Component, Path, PathBuf};

use exec_domain::reliability::ServiceError;

use super::files::invalid;
use crate::studio::folder_names;

pub(crate) fn title(value: &str) -> Result<&str, ServiceError> {
    folder_names::trimmed_title(value)
        .ok_or_else(|| invalid("Provide an artifact title up to 256 characters."))
}

pub(crate) fn slug(value: &str) -> Result<&str, ServiceError> {
    folder_names::is_slug(value)
        .then_some(value)
        .ok_or_else(|| {
            invalid("Artifact folder names must be lowercase letters, numbers, and hyphens.")
        })
}

pub(crate) fn slug_from_title(raw_title: &str) -> Result<String, ServiceError> {
    let clean = title(raw_title)?;
    let mut base = String::new();
    for ch in clean.chars() {
        if ch.is_ascii_alphanumeric() {
            base.push(ch.to_ascii_lowercase());
        } else if !base.is_empty() && !base.ends_with('-') {
            base.push('-');
        }
        if base.len() >= 48 {
            break;
        }
    }
    while base.ends_with('-') {
        base.pop();
    }
    if base.is_empty() {
        base = "artifact".to_owned();
    }
    Ok(base)
}

/// Validates a relative path inside an artifact folder (e.g. `index.html`, `scripts/app.js`, `styles/main.css`).
pub(crate) fn validate_rel_path(rel: &str) -> Result<PathBuf, ServiceError> {
    let trimmed = rel.trim();
    if trimmed.is_empty() || trimmed.len() > 256 || trimmed.contains('\\') {
        return Err(invalid("Invalid artifact file path."));
    }
    let path = Path::new(trimmed);
    if path.is_absolute() {
        return Err(invalid("Artifact file paths must be relative."));
    }
    let mut normalized = PathBuf::new();
    let mut depth = 0_usize;
    for component in path.components() {
        match component {
            Component::Normal(part) => {
                let name = part
                    .to_str()
                    .ok_or_else(|| invalid("Artifact file names must be UTF-8."))?;
                if name.starts_with('.') || name.is_empty() || name.len() > 128 {
                    return Err(invalid(
                        "Hidden or empty file names are not allowed in artifacts.",
                    ));
                }
                if depth == 0 && name.eq_ignore_ascii_case("artifact.json") {
                    return Err(invalid("The artifact manifest path is reserved."));
                }
                normalized.push(name);
                depth += 1;
            }
            _ => return Err(invalid("Path traversal is not allowed in artifacts.")),
        }
    }
    if depth == 0 || depth > 4 {
        return Err(invalid("Artifact file path depth must be between 1 and 4."));
    }
    Ok(normalized)
}
