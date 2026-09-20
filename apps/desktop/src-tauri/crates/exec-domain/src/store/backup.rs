//! Consistent point-in-time backup of the local SQLite database.
//!
//! Feature: `planning/features/2026-07-30-worktree-conversation-ledger.md` (L0
//! backup/restore drill, extended by L5).
//!
//! The database runs in WAL mode, so the `.db` file alone is **not** a backup:
//! recent commits may live only in `-wal` until a checkpoint. Copying the file
//! by itself produces a silently stale database. `VACUUM INTO` asks SQLite to
//! write a fully self-contained, defragmented copy of the committed state,
//! which is exactly the "quiesced backup path" the Technical PRD requires.
//!
//! Writing to a temporary name and renaming into place keeps a crash from
//! leaving a truncated file that looks like a usable backup.

// Backup creation is live today; validated recovery is intentionally prepared
// for the forthcoming recovery flow and remains covered by unit tests.
#![allow(dead_code)]

mod pre_v39;
mod recovery;
mod retention;
mod scheduling;
mod store_copy;
mod validation;

pub use pre_v39::create_pre_v39_backup;
pub(crate) use recovery::restore_backup_to;
pub use retention::retire_stale_backups;
pub use scheduling::{run_scheduled_backup, BackupActivityProbe};
pub(crate) use validation::validate_backup;

#[cfg(test)]
mod tests;
