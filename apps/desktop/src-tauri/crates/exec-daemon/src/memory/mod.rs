//! Memory subsystem integration in exec-daemon.

pub mod client;
pub mod curation_driver;
pub mod golden;
pub mod golden_metrics;
pub mod hints;
mod intake_driver;
pub mod judge_exec;
pub mod outbox;
pub mod process;
mod process_binary;
mod process_monitor;
pub mod provider;
pub mod provider_handlers;
mod provider_inputs;
mod provider_search;
mod search_driver;
pub mod writer_exec;
mod writer_failure;
mod writer_output;
mod writer_prompt;
mod writer_route;

pub use client::MemoryManager;
pub use outbox::run_outbox_forwarder;
pub use process::MemorySupervisor;
pub use provider::MemoryProvider;
