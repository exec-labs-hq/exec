//! Consistent point-in-time backup of the local SQLite database.
//!
//! Feature: `planning/features/2026-07-30-worktree-conversation-ledger.md` (L0
//! backup/restore drill, extended by L5).
//!
//! A scheduled backup refreshes a single, self-contained checkpoint. The
//! source database and its WAL can share blocks with a copy-on-write clone on
//! macOS. Other filesystems use SQLite to create a compact snapshot.
//!
//! Writing to a temporary name and renaming into place keeps a crash from
//! leaving a truncated file that looks like a usable backup.

// Backup creation is live today; validated recovery is intentionally prepared
// for the forthcoming recovery flow and remains covered by unit tests.
#![allow(dead_code)]

mod clone;
mod pre_v39;
mod preferences;
mod recovery;
mod retention;
mod scheduling;
mod snapshot;
mod store_copy;
mod validation;

pub use pre_v39::create_pre_v39_backup;
pub use preferences::{BackupInterval, BackupPreferences};
pub use retention::retire_stale_backups;
pub use scheduling::{run_scheduled_backup, BackupActivityProbe};

#[cfg(test)]
mod scheduled_tests;
#[cfg(test)]
mod tests;
