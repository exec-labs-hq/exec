//! Reviewed source adapters and their bounded record helpers.

pub mod antigravity;
pub mod locate;
mod claude_code;
mod codex;
mod contracts;
mod droid;
pub mod opencode;
mod pi;
mod records;
mod registry;

pub use super::types::AgentExperience;
pub use contracts::{ResumeContract, SessionHeader, SessionSourceAdapter};
pub use records::{
    authored_user_text, has_type, is_authored_prompt, is_jsonl_transcript, path_field,
    string_field, timestamp_field,
};
pub use registry::{adapter, adapters};
