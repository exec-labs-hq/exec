//! Reviewed source adapters and their bounded record helpers.

pub mod antigravity;
mod claude_code;
mod codex;
mod contracts;
mod copilot;
mod cursor;
mod grok_build;
pub mod locate;
mod muse_code;
pub mod opencode;
mod pi;
mod prime_agent;
mod records;
mod registry;

pub use super::types::AgentExperience;
pub use contracts::{ResumeContract, SessionHeader, SessionSourceAdapter};
pub use records::{
    authored_user_text, has_type, is_authored_prompt, is_jsonl_transcript, path_field,
    read_companion_json, string_field, text_parts, timestamp_field, unwrap_user_query,
};
pub use registry::{adapter, adapters};
