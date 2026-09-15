//! A durable, one-line record of why a daemon boot could not open the store.
//!
//! When `execd` fails to open the local database for an actionable reason - not
//! enough free space, or a database a newer Exec wrote - the process exits
//! before its socket is ever served. Without this record the desktop shell only
//! observes a connect timeout and can say nothing more useful than "the engine
//! isn't responding, try again", which is wrong and unactionable for these two
//! cases.
//!
//! `execd` clears this file at the start of every boot attempt and writes it
//! only when a boot fails for one of these reasons, so a value the shell reads
//! after a failed connect always describes the current attempt. The shell maps
//! it to a specific, actionable health message.

use std::path::{Path, PathBuf};

use exec_domain::store::migrations::{MigrationError, MigrationPreflightError};
use serde::{Deserialize, Serialize};

const FILE_NAME: &str = "execd-boot-status.json";

/// Why the current boot attempt could not open the store, when the reason is
/// something the user can act on.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "reason", rename_all = "snake_case")]
pub enum BootStatus {
    /// The upgrade needs more free space than the disk has.
    NeedsSpace { required_additional_bytes: u64 },
    /// The database was written by a newer Exec this build cannot open.
    NeedsUpdate,
}

fn status_path(data_root: &Path) -> PathBuf {
    data_root.join(FILE_NAME)
}

/// Classifies a store preflight failure into an actionable status, or `None`
/// when the failure is generic (a plain "unavailable" is the honest message).
pub fn from_preflight(error: &MigrationPreflightError) -> Option<BootStatus> {
    match error {
        MigrationPreflightError::InsufficientSpace {
            required,
            available,
        } => Some(BootStatus::NeedsSpace {
            required_additional_bytes: required.saturating_sub(*available),
        }),
        MigrationPreflightError::Database(MigrationError::InconsistentHistory { .. }) => {
            Some(BootStatus::NeedsUpdate)
        }
        _ => None,
    }
}

/// Records the current boot attempt's actionable failure. Best effort: a write
/// failure must never mask the original boot error.
pub fn write(data_root: &Path, status: &BootStatus) {
    if let Ok(serialized) = serde_json::to_vec(status) {
        let _ = std::fs::write(status_path(data_root), serialized);
    }
}

/// Reads the actionable failure recorded for the current boot attempt, if any.
pub fn read(data_root: &Path) -> Option<BootStatus> {
    let raw = std::fs::read(status_path(data_root)).ok()?;
    serde_json::from_slice(&raw).ok()
}

/// Clears any prior record so a value read later reflects only this attempt.
pub fn clear(data_root: &Path) {
    let _ = std::fs::remove_file(status_path(data_root));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn insufficient_space_becomes_a_needs_space_status_with_the_shortfall() {
        let error = MigrationPreflightError::InsufficientSpace {
            required: 500,
            available: 200,
        };
        assert_eq!(
            from_preflight(&error),
            Some(BootStatus::NeedsSpace {
                required_additional_bytes: 300
            })
        );
    }

    #[test]
    fn an_inconsistent_history_becomes_needs_update() {
        let error = MigrationPreflightError::Database(MigrationError::InconsistentHistory {
            applied: vec![1, 2],
            latest_known: 1,
        });
        assert_eq!(from_preflight(&error), Some(BootStatus::NeedsUpdate));
    }

    #[test]
    fn a_generic_preflight_failure_has_no_actionable_status() {
        assert_eq!(from_preflight(&MigrationPreflightError::Corrupt), None);
    }

    #[test]
    fn write_then_read_round_trips_and_clear_removes_it() {
        let dir = std::env::temp_dir().join(format!("execd-boot-status-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let status = BootStatus::NeedsSpace {
            required_additional_bytes: 42,
        };
        write(&dir, &status);
        assert_eq!(read(&dir), Some(status));
        clear(&dir);
        assert_eq!(read(&dir), None);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
