//! Memory subsystem integration in exec-daemon.

mod alias_cache;
pub mod client;
pub mod curation_driver;
pub mod golden;
pub mod golden_metrics;
pub mod hints;
mod intake_driver;
pub mod judge_exec;
mod judge_pace;
pub mod oss_gate;
pub mod outbox;
pub mod process;
mod process_binary;
mod process_host;
mod process_inproc;
#[cfg(test)]
mod process_inproc_tests;
mod process_monitor;
#[cfg(test)]
mod process_tests;
pub mod provider;
mod provider_catalog;
mod provider_inputs;
mod provider_note_catalog;
mod provider_output;
mod provider_projects;
mod provider_remember;
mod provider_retrieve;
pub mod writer_exec;
mod writer_failure;
mod writer_format;
mod writer_output;
mod writer_prompt;
mod writer_route;

pub use client::MemoryManager;
pub use oss_gate::OssMemoryGate;
pub use outbox::{run_outbox_forwarder, run_outbox_forwarder_gated};
pub use process::MemorySupervisor;
#[doc(hidden)]
pub use process_binary::resolve_workspace_binary;
pub use provider::MemoryProvider;

mod external_policy;
