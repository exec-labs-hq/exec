//! Ingest pipeline modules (redaction, envelope, normalization, deduplication, spool, pipeline).

pub mod dedupe;
pub mod envelope;
mod metadata;
pub mod normalize;
pub mod pipeline;
pub mod redact;
pub(crate) mod replay;
pub mod spool;

pub use envelope::{IngestBatch, IngestEventEnvelope};
pub use pipeline::ingest_single_event;
pub use redact::scrub_secrets;
pub use spool::SpoolManager;
