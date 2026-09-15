//! Durable machine-execution state for delegation.
//!
//! This facade preserves the store API while keeping admission, attempt,
//! projection, and machine-local skill persistence independently readable.

mod admission;
mod admission_support;
mod attempts;
mod retry;
mod run_read;
mod runs;
mod skills;
mod types;
mod worker_view;

#[cfg(test)]
mod tests;

#[allow(unused_imports)]
pub use types::{
    Admission, AdmissionLimits, AdmissionOutcome, AdmissionRefusal, AdmitWorker, WorkerScope,
    MAX_ACTIVE_MUTATION_WORKERS_CEILING, MAX_ACTIVE_WORKERS_CEILING, QUIET_AFTER_MS,
};
#[allow(unused_imports)]
pub use types::{
    InterfaceMode, MutationCapability, PlanDecisionView, RunView, SkillInstallation,
    WorkerLiveness, WorkerView,
};
