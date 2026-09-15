//! Host-neutral Git helpers for durable Loop workspaces.

pub mod caches;
pub mod git;
pub mod locks;
pub mod preparation;
pub mod provision;
pub mod report_commit;
pub mod reuse;
pub mod settlement;
pub mod workflow;

#[cfg(test)]
mod tests;

pub use preparation::prepare;
pub use report_commit::{report_ref, PIN_NAMESPACE};
pub use settlement::{record_settlement, Settlement};
