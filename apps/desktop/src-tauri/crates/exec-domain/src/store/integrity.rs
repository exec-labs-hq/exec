//! Payload-free transcript integrity inspection.
//!
//! This module reports only counts, byte totals, and timings. It never returns
//! item text, metadata, native identifiers, paths, or artifact digests.

mod artifacts;
mod database;
mod health;
mod service;
mod staging;
mod types;

pub use types::{
    ArtifactIntegrity, DatabaseIntegrity, StagingIntegrity, TranscriptIntegrityReport,
};
