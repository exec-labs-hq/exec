//! Where metrics state lives on disk, and whether the person has allowed it.
//!
//! Consent is a marker file, not a database row, so the choice is honored before
//! anything else starts and survives a database problem. `DO_NOT_TRACK=1` and
//! `EXEC_METRICS=0` turn collection off for the whole process, whatever the file says.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

const DISABLED_MARKER: &str = "disabled";
const INSTALL_ID_FILE: &str = "install_id";
const PENDING_FILE: &str = "pending.json";
const RUNNING_MARKER: &str = "running";

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MetricsConsentState {
    pub enabled: bool,
    pub locked_by_environment: bool,
}

#[derive(Clone)]
pub(super) struct Paths {
    base: PathBuf,
}

impl Paths {
    pub(super) fn new(base: PathBuf) -> Self {
        Self { base }
    }

    pub(super) fn base(&self) -> &Path {
        &self.base
    }

    pub(super) fn spool(&self) -> PathBuf {
        exec_runtime_metrics::spool_directory(&self.base)
    }

    pub(super) fn pending(&self) -> PathBuf {
        self.base.join(PENDING_FILE)
    }

    pub(super) fn running_marker(&self) -> PathBuf {
        self.base.join(RUNNING_MARKER)
    }

    pub(super) fn disabled_marker(&self) -> PathBuf {
        self.base.join(DISABLED_MARKER)
    }

    pub(super) fn install_id_file(&self) -> PathBuf {
        self.base.join(INSTALL_ID_FILE)
    }
}

/// Whether the environment forbids collection, whatever the person chose.
pub(super) fn blocked_by_environment(var: impl Fn(&str) -> Option<String>) -> bool {
    var("DO_NOT_TRACK").is_some_and(|value| value == "1")
        || var("EXEC_METRICS").is_some_and(|value| value == "0")
        // The sealed mode, never a runtime variable: a commercial release cannot be switched off by its
        // launch environment.
        || crate::oss::is_oss_mode()
}

/// Collection is on unless the person turned it off or the environment forbids it.
pub(super) fn enabled(paths: &Paths, blocked: bool) -> bool {
    !blocked && !paths.disabled_marker().exists()
}

pub(super) fn set_consent(paths: &Paths, allowed: bool, blocked: bool) -> io::Result<()> {
    if blocked {
        return Ok(());
    }
    let marker = paths.disabled_marker();
    if allowed {
        match fs::remove_file(&marker) {
            Ok(()) => {
                exec_runtime_metrics::sync_dir(&paths.base);
                Ok(())
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
            Err(error) => Err(error),
        }
    } else {
        exec_runtime_metrics::write_private_atomic(&marker, b"")
    }
}

/// A random id for this install, kept so a day's activity from one install is
/// one row. It is not derived from the machine or the account.
pub(super) fn install_id(paths: &Paths) -> io::Result<String> {
    let path = paths.install_id_file();
    if fs::symlink_metadata(&path).is_ok_and(|meta| meta.file_type().is_file()) {
        if let Ok(existing) = fs::read_to_string(&path) {
            let existing = existing.trim();
            if is_install_id(existing) {
                return Ok(existing.to_owned());
            }
        }
    }
    let id = uuid::Uuid::new_v4().to_string();
    exec_runtime_metrics::write_private_atomic(&path, id.as_bytes())?;
    Ok(id)
}

/// Lower-case hyphenated UUID, the shape the API stores.
fn is_install_id(value: &str) -> bool {
    value.len() == 36 && uuid::Uuid::parse_str(value).is_ok() && value == value.to_ascii_lowercase()
}

/// Removes everything held or persisted for telemetry when the person opts out.
pub(super) fn discard_stored(paths: &Paths) {
    exec_runtime_metrics::remove_pending(&paths.pending());
    discard_pending_temps(paths);
    if paths.spool().exists() {
        let _ = fs::remove_dir_all(paths.spool());
    }
    let _ = fs::remove_file(paths.install_id_file());
    let _ = fs::remove_file(paths.running_marker());
    exec_runtime_metrics::sync_dir(&paths.base);
}

// Only explicit opt-out may discard unique temporary files owned by other writes.
fn discard_pending_temps(paths: &Paths) {
    let Ok(entries) = fs::read_dir(paths.base()) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(suffix) = name
            .to_str()
            .and_then(|name| name.strip_prefix("pending-"))
            .and_then(|name| name.strip_suffix(".tmp"))
        else {
            continue;
        };
        let mut count = 0;
        let numeric = suffix.split('-').all(|part| {
            count += 1;
            !part.is_empty() && part.bytes().all(|b| b.is_ascii_digit())
        });
        if numeric && (count == 2 || count == 3) {
            let _ = fs::remove_file(entry.path());
        }
    }
}

#[cfg(test)]
#[path = "settings_tests.rs"]
mod tests;
