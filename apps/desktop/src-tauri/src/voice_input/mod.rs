//! Voice Input Host process boundary.
//!
//! This module supervises the TypeScript process responsible for microphone
//! capture and final user transcripts.  Coding sessions, models, commands,
//! tools, and approvals belong exclusively to `harness_host`.

pub mod bridge;
#[allow(dead_code)]
pub mod protocol;
mod runtime_paths;
