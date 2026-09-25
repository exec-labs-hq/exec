//! Durable machine-execution state for delegation.
//!
//! This facade preserves the store API while keeping admission, attempt,
//! projection, and machine-local skill persistence independently readable.

mod admission;
mod admission_support;
mod attempts;
mod capacity;
mod delivery;
mod fallback;
mod file_channel;
mod mailbox;
mod questions;
mod queue;
mod receipts;
mod reports;
mod retry;
mod run_lifecycle;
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
#[path = "orchestration/attempt_status_tests.rs"]
mod attempt_status_tests;
#[cfg(test)]
#[path = "orchestration/delivery_question_tests.rs"]
mod delivery_question_tests;
#[cfg(test)]
#[path = "orchestration/delivery_test_support.rs"]
mod delivery_test_support;
#[cfg(test)]
#[path = "orchestration/delivery_tests.rs"]
mod delivery_tests;
#[cfg(test)]
#[path = "orchestration/fallback_tests.rs"]
mod fallback_tests;
#[cfg(test)]
#[path = "orchestration/startup_reconciliation_tests.rs"]
mod startup_reconciliation_tests;
#[cfg(test)]
mod tests;

pub use attempts::SettledConversationWorker;
pub use capacity::CapacitySnapshot;
pub use delivery::{
    DeliveryStatus, ReportDisposition, ReportInput, ReportKind, ReportWrite, ResultSource,
};
pub use file_channel::{
    ControlRun, ControlRunRequest, DirectParentWakeCandidate, FileChannelWorker,
    FileChannelWorktree, ParentMailboxWake, ProcessedRequestWrite, SettledFileChannelRun,
    StopOperation, StopOperationCause, StopOperationStart, StopPreview, StopScope, StopTarget,
    StopTargetKind, WorkerRole, WorkerStatusMirror, STOP_OPERATION_STALE,
};
pub use mailbox::{mailbox_key, MailboxEntry, MailboxKind, MAX_MAILBOX_PAYLOAD_CHARS};
pub use questions::{
    ActiveQuestion, ActiveQuestionState, AnswerClaim, ExpiredQuestion, QuestionDisposition,
    QuestionInput, QuestionWrite, QUESTION_MAX_SCALARS, QUESTION_TIMEOUT_MS,
};
pub use queue::{QueueEnqueue, QueuedRequest};
pub use runtime_events::TerminalRuntimeEvent;
#[allow(unused_imports)]
pub use types::{
    machine_active_workers_ceiling, Admission, AdmissionLimits, AdmissionOutcome, AdmissionRefusal,
    AdmitWorker, DelegationReceiptCreate, DelegationReceiptRequest, WorkerScope,
    MAX_ACTIVE_MUTATION_WORKERS_CEILING, MAX_ACTIVE_WORKERS_CEILING, MAX_TASK_BYTES,
    QUIET_AFTER_MS,
};
#[allow(unused_imports)]
pub use types::{
    DelegationReceiptState, DelegationReceiptView, InterfaceMode, MutationCapability, RunView,
    SkillInstallation, WorkerLiveness, WorkerView,
};
pub use wake::{ReseatProfile, WakeCandidate};
pub use worker_digest::{
    WorkerDigest, WorkerDigestPage, WORKER_DIGEST_PAGE_MAX, WORKER_DIGEST_START,
};
