//! Memory-owned exec.db baseline migrations.
use thiserror::Error;
#[derive(Error, Debug)]
pub enum MigrationError {
    #[error("Database error: {0}")]
    Database(#[from] rusqlite::Error),
    #[error("Migration {0} checksum mismatch: expected {1}, found {2}")]
    ChecksumMismatch(u32, String, String),
    #[error("Database schema version {0} is newer than supported version {1}")]
    NewerSchema(u32, u32),
}
pub use super::runtime_migrate::run_runtime_migrations as run_migrations;
