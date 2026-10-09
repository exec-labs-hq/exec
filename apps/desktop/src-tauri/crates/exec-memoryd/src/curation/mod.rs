//! Bounded background curation of completed chat trajectories.

pub mod chat_fingerprint;
pub mod checkpoint;
mod confidence;
pub mod control;
pub mod enqueue;
pub mod filter;
pub mod gate;
pub mod gates;
pub mod machine;
mod report_token;
mod score_retention;
pub mod story;
pub mod tagging;
pub mod triage;
pub mod write_stage;
pub mod writer;
mod writer_context;
mod writer_relation;
pub(crate) mod writer_request;
mod writer_scope;

pub use control::{dismiss_job, heartbeat, retry_processing};
pub use enqueue::{mark_completed, run_sweeper, sweep_once};
pub use gates::CurationGates;
pub use machine::{curation_next, curation_report};
