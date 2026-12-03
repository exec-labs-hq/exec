//! Voice Input Host process boundary.
//!
//! This module supervises the TypeScript process responsible for microphone
//! capture and final user transcripts.  Coding sessions, models, commands,
//! tools, and approvals belong exclusively to `harness_host`.

pub mod bridge;
mod call_record;
pub mod commands;
pub(crate) mod dictation;
mod guard;
pub(crate) use guard::console_only;
pub(crate) mod history;
pub(crate) mod onboarding;
#[allow(dead_code)]
pub mod protocol;
mod runtime_paths;
mod shutdown;
mod talk_cues;
mod task_status;
mod tool_output;
pub(crate) mod wake;
