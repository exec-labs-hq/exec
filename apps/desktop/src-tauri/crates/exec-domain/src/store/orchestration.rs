//! Durable machine-execution state for delegation.
//!
//! This facade preserves the store API while keeping admission, attempt,
//! projection, and machine-local skill persistence independently readable.

mod admission;
mod admission_support;
mod attempts;
mod capacity;
mod mailbox;
mod queue;
mod receipts;
mod retry;
mod run_read;
mod runs;
mod runtime_events;
mod skills;
mod startup_reconciliation;
mod types;
mod wake;
mod worker_digest;
mod worker_view;

#[cfg(test)]
#[path = "orchestration/admission_m8_tests.rs"]
mod admission_m8_tests;
#[cfg(test)]
#[path = "orchestration/startup_reconciliation_tests.rs"]
mod startup_reconciliation_tests;
#[cfg(test)]
mod tests;

pub use capacity::CapacitySnapshot;
pub use mailbox::{mailbox_key, MailboxEntry, MailboxKind, MAX_MAILBOX_PAYLOAD_CHARS};
pub use queue::{QueueEnqueue, QueuedRequest};
pub use runtime_events::TerminalRuntimeEvent;
#[allow(unused_imports)]
pub use types::{
    Admission, AdmissionLimits, AdmissionOutcome, AdmissionRefusal, AdmitWorker,
    DelegationReceiptCreate, DelegationReceiptRequest, WorkerScope,
    MAX_ACTIVE_MUTATION_WORKERS_CEILING, MAX_ACTIVE_WORKERS_CEILING, QUIET_AFTER_MS,
};
#[allow(unused_imports)]
pub use types::{
    DelegationReceiptState, DelegationReceiptView, InterfaceMode, MutationCapability,
    PlanDecisionView, RunView, SkillInstallation, WorkerLiveness, WorkerView,
};
pub use wake::{ReseatProfile, WakeCandidate};
pub use worker_digest::{
    WorkerDigest, WorkerDigestPage, WORKER_DIGEST_PAGE_MAX, WORKER_DIGEST_START,
};
