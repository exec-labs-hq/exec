//! Durable machine-execution state for delegation.
//!
//! This facade preserves the store API while keeping admission, attempt,
//! projection, and machine-local skill persistence independently readable.

mod admission;
mod admission_support;
mod attempts;
mod mailbox;
mod queue;
mod receipts;
mod retry;
mod run_read;
mod runs;
mod runtime_events;
mod skills;
mod types;
mod worker_view;

#[cfg(test)]
mod tests;

pub use mailbox::{MAX_MAILBOX_PAYLOAD_CHARS, MailboxEntry, MailboxKind, mailbox_key};
pub use queue::QueuedRequest;
pub use runtime_events::TerminalRuntimeEvent;
#[allow(unused_imports)]
pub use types::{
    Admission, AdmissionLimits, AdmissionOutcome, AdmissionRefusal, AdmitWorker,
    DelegationReceiptCreate, DelegationReceiptRequest, MAX_ACTIVE_MUTATION_WORKERS_CEILING,
    MAX_ACTIVE_WORKERS_CEILING, QUIET_AFTER_MS, WorkerScope,
};
#[allow(unused_imports)]
pub use types::{
    DelegationReceiptState, DelegationReceiptView, InterfaceMode, MutationCapability,
    PlanDecisionView, RunView, SkillInstallation, WorkerLiveness, WorkerView,
};
