//! Reviewed source adapters and their bounded record helpers.

pub mod antigravity;
mod claude_code;
mod codex;
mod command_code;
mod contracts;
mod copilot;
mod cursor;
mod grok_build;
pub mod locate;
pub mod opencode;
mod pi;
mod prime_agent;
mod qwen_code;
mod records;
mod registry;

pub use super::types::AgentExperience;
pub use contracts::{ResumeContract, SessionHeader, SessionSourceAdapter};
pub use records::{
    authored_user_text, has_type, is_authored_prompt, is_jsonl_transcript, path_field,
    read_companion_json, string_field, text_parts, timestamp_field, unwrap_user_query,
};
pub use registry::{adapter, adapters};
