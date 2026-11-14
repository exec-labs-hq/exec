//! `exec-memory-protocol`: Framing, types, requests, responses, and client for exec-memoryd.

pub mod actor;
pub mod chat_processing;
pub mod client;
pub mod draft;
pub mod errors;
pub mod events;
pub mod frames;
pub mod judge_types;
pub mod limits;
pub mod notes;
pub mod outcomes;
pub mod processing;
pub mod recovery;
pub mod requests;
pub mod responses;
pub mod settings;
pub mod settings_migrate;
pub mod source_types;
pub mod steps;
pub mod types;
pub mod version;

pub use actor::{Actor, ActorKind, Via};
pub use chat_processing::*;
pub use client::MemoryClient;
pub use draft::{MemoryDraft, RawDraft};
pub use errors::MemoryProtocolError;
pub use events::{EventAction, MemoryEvent};
pub use judge_types::*;
pub use limits::*;
pub use notes::*;
pub use outcomes::*;
pub use processing::*;
pub use recovery::*;
pub use requests::{MemoryOp, MemoryRequest};
pub use responses::{MemoryResponse, MemoryResult};
pub use settings::{MemorySettings, SettingsPatch, TERMINAL_ID_PREFIX};
pub use steps::*;
pub use types::*;
pub use version::{is_compatible, MEMORY_PROTOCOL_VERSION};

#[cfg(test)]
mod notes_tests;
