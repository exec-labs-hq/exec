//! Account-owned external MCP registrations. Secrets never enter persistent rows.
mod control;
mod grant;
mod lifecycle;
mod registrations;
mod sessions;
mod types;
mod work;
pub use types::*;
#[cfg(test)]
mod tests;

pub(super) use lifecycle::fence_run;
pub(super) use sessions::capability_lineage;

#[cfg(test)]
mod bind_fence_tests;
#[cfg(test)]
mod capability_tests;
#[cfg(test)]
mod delegation_tests;
#[cfg(test)]
mod lease_tests;
#[cfg(test)]
mod lifecycle_tests;
#[cfg(test)]
mod loop_authority_tests;
#[cfg(test)]
mod registration_limits_tests;
#[cfg(test)]
mod root_stop_tests;
#[cfg(test)]
mod settlement_guards_tests;
#[cfg(test)]
mod work_tests;
