//! File-authoritative memory storage. Callers own project/caller authorization.
mod atomic_replace;
mod catalog;
pub(crate) mod dir;
mod format;
mod index;
mod lane;
mod model;
mod mutations;
mod read_ref;
mod revisions;
mod spool;
mod spool_capture;
mod spool_limits;
mod spool_prune;
mod spool_review;
mod store;
mod validation;

pub use catalog::{Catalog, CatalogEntry, UnreadableNote};
pub use format::{parse, render};
pub use lane::Lane;
pub use model::{Note, NoteScope, Revision};
pub use spool::{RecoveryFiles, RecoverySpool};
pub use store::{NoteRead, NoteStore};

use std::path::PathBuf;
#[derive(Debug, thiserror::Error)]
pub enum NoteError {
    #[error("Invalid memory note: {0}")]
    Invalid(String),
    #[error("Memory write conflict: {reason}")]
    Conflict {
        reason: &'static str,
        recovery_paths: Vec<PathBuf>,
    },
    #[error("Memory catalog is incomplete")]
    IncompleteCatalog,
    #[error("Safe file publication is unsupported")]
    Unsupported,
    #[error("Memory resource limit reached")]
    Limit,
    #[error("Memory file access failed: {0}")]
    Io(#[from] std::io::Error),
}
pub type Result<T> = std::result::Result<T, NoteError>;
pub fn content_hash(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    format!("{:x}", Sha256::digest(bytes))
}
pub(crate) fn conflict(reason: &'static str) -> NoteError {
    NoteError::Conflict {
        reason,
        recovery_paths: vec![],
    }
}

#[cfg(test)]
mod tests_dir_read;
#[cfg(test)]
mod tests_format;
#[cfg(test)]
mod tests_publication;
#[cfg(test)]
mod tests_recovery;
#[cfg(test)]
mod tests_resources;
#[cfg(test)]
mod tests_store;
