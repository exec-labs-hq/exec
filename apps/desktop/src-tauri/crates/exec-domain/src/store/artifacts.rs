//! Content-addressed storage for payloads intentionally kept out of SQLite.
//!
//! The ledger stores durable metadata and references. This facade preserves
//! the artifact-store API while filesystem and SQLite responsibilities remain
//! in cohesive implementation modules.

#![allow(dead_code)]

mod content;
mod finalize;
mod helpers;
mod ingest;
mod inventory;
mod lifecycle;
mod queries;
mod staging;
mod types;

#[cfg(test)]
mod tests;

pub use types::ItemArtifactSummary;
pub use types::{
    ArtifactIngestRecord, ArtifactReadIdentity, ArtifactStore, ArtifactWriteGrant,
    FinalizeStagingRequest, FinalizedArtifact, FinalizedArtifactIngest, NewArtifactIngest,
    StagingDiagnosticEntry, StoredArtifact, MAX_ARTIFACT_BYTES, MAX_ARTIFACT_RANGE_BYTES,
};
