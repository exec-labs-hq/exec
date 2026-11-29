//! Durable machine-execution state for delegation.
//!
//! This facade preserves the store API while keeping admission, attempt,
//! projection, and machine-local skill persistence independently readable.

mod admission;
mod admission_support;
mod attempt_settle;
mod attempts;
mod audience;
mod bind;
mod bind_defer;
mod capacity;
mod capacity_view;
mod confirmed_stop;
mod console_message_view;
mod console_messages;
mod control_root;
mod delegate_admit;
mod delegate_guards;
mod delegate_prepare;
mod delegate_receipts;
mod dependency_inputs;
mod dispatch_apply;
mod dispatch_dependencies;
mod dispatch_queue;
mod dispatch_snapshot;
mod envelopes;
pub(in crate::store) mod external_lifecycle;
mod finalize;
mod gate;
mod identity;
mod inbox;
mod lease;
mod lease_actions;
mod message_delivery;
mod message_rows;
mod messages;
mod messages_questions;
mod messages_retention;
mod parent_wakes;
mod peek;
mod personal_deadline;
mod personal_receipts;
mod personal_startup;
mod personal_waits;
mod personal_wake_budget;
mod promotion;
mod queue;
mod receipts;
mod reconcile;
mod reports;
mod reseat;
mod retry;
mod run_lifecycle;
mod run_read;
mod sandbox_worker;
pub use sandbox_worker::SandboxWorkerPlacement;
mod runs;
mod runtime_events;
mod send;
mod send_limits;
mod send_store;
mod send_target;
mod session_budget;
mod skills;
mod startup_reconciliation;
mod status;
mod status_roster;
mod stop_operations;
mod swarm;
mod system_message;
mod thread_sessions;
mod types;
mod worker_digest;
mod worker_rows;
mod worker_view;
mod worktree_ledger;

pub(crate) use personal_receipts::PersonalResult;
pub use personal_receipts::{
    PersonalReceiptStatus, PersonalReportSource, PersonalResource, PersonalResourceKind,
    PersonalResourceState, PersonalResourceSurface, PersonalWorkerReceipt,
};
pub use personal_waits::{PersonalWaitKind, PersonalWaitingOn};

#[cfg(test)]
#[path = "orchestration/admission_m8_tests.rs"]
mod admission_m8_tests;
#[cfg(test)]
#[path = "orchestration/attempt_status_tests.rs"]
mod attempt_status_tests;
#[cfg(test)]
#[path = "orchestration/console_tests.rs"]
mod console_tests;
#[cfg(test)]
#[path = "orchestration/control_root_tests.rs"]
mod control_root_tests;
#[cfg(test)]
#[path = "orchestration/inbox_tests.rs"]
mod inbox_tests;
#[cfg(test)]
#[path = "orchestration/message_fixture.rs"]
pub(crate) mod message_fixture;
#[cfg(test)]
#[path = "orchestration/messages_capacity_tests.rs"]
mod messages_capacity_tests;
#[cfg(test)]
#[path = "orchestration/messages_questions_tests.rs"]
mod messages_questions_tests;
#[cfg(test)]
#[path = "orchestration/messages_retention_tests.rs"]
mod messages_retention_tests;
#[cfg(test)]
#[path = "orchestration/messages_tests.rs"]
mod messages_tests;
#[cfg(test)]
#[path = "orchestration/reseat_on_disk_tests.rs"]
mod reseat_on_disk_tests;
#[cfg(test)]
#[path = "orchestration/reseat_tests.rs"]
mod reseat_tests;
#[cfg(test)]
#[path = "orchestration/send_fixture.rs"]
pub(crate) mod send_fixture;
#[cfg(test)]
#[path = "orchestration/send_result_tests.rs"]
mod send_result_tests;
#[cfg(test)]
#[path = "orchestration/send_tests.rs"]
mod send_tests;
#[cfg(test)]
#[path = "orchestration/startup_reconciliation_tests.rs"]
mod startup_reconciliation_tests;
#[cfg(test)]
#[path = "orchestration/stop_operations_tests.rs"]
mod stop_operations_tests;
#[cfg(test)]
mod tests;
#[cfg(test)]
#[path = "orchestration/thread_sessions_tests.rs"]
mod thread_sessions_tests;

pub use attempts::{ConversationWorker, InitialPromptFailure};
pub use audience::Audience;
pub use bind::Bind;
pub use capacity::CapacitySnapshot;
pub use capacity_view::CapacityView;
pub use console_message_view::{ConsoleMessage, ConsoleMessagesPage};
pub use console_messages::{MessagesQuery, PersonSend, CONSOLE_MESSAGES_PAGE};
pub(in crate::store) use control_root::ensure_run_root_in;
pub use control_root::{ControlRun, ControlRunRequest};
pub use delegate_prepare::Prepared;
pub use finalize::{PruneTarget, WorkerContext};
pub use gate::{
    close as close_gate, ensure_open as ensure_gate_open, outstanding as subtree_outstanding,
    Outstanding as SubtreeOutstanding,
};
pub use identity::{agent_by_path, agent_for_conversation, Agent};
pub use inbox::{
    acked_through, acknowledge_through, pinned_unread_count, read_inbox, unread_count, InboxPage,
};
pub use lease::{
    acquire_as_parent, acquire_lease, holder as lease_holder, lease_held, purge_lapsed,
    release as release_lease, release_parent_leases, Held, Holder, LeaseKind,
};
pub use lease_actions::{LeaseAction, LeaseState};
pub use message_delivery::{undelivered_messages, undelivered_wake_messages};
pub use message_rows::{message_by_id, messages_after, MessageRow};
pub use messages::{insert_message, InsertOutcome, NewMessage, Sender};
pub use messages_questions::{
    count_open_questions_from, open_questions_to, resolve_question, resolve_questions_about,
    resolve_questions_from,
};
pub use messages_retention::prune_run_messages;
pub use peek::{Peek, PEEK_LIMIT};
pub use promotion::PromotionPlan;
pub use queue::{QueueEnqueue, QueuedRequest};
pub use reconcile::Reconciled;
pub use reports::ReportPage;
pub use reseat::ReseatProfile;
pub use runtime_events::TerminalRuntimeEvent;
pub use send::{send, Delivered, SendReceipt};
pub use session_budget::HOST_SESSION_CAP;
pub use status::{EnvelopePage, Status, StatusQuery, ROSTER_PAGE, ROSTER_PAGE_MAX};
pub use status_roster::{DigestRow, PageCursor, RosterRow};
pub use stop_operations::{
    AgentStop, StopMode, StopOperation, StopOperationCause, StopOperationStart, StopPreview,
    StopScope, StopState, StopTarget, StopTargetKind, STOP_OPERATION_STALE,
};
#[allow(unused_imports)]
pub use thread_sessions::{SessionCounts, SessionRow, ThreadSessions};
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
pub use worker_digest::{
    WorkerDigest, WorkerDigestPage, WORKER_DIGEST_PAGE_MAX, WORKER_DIGEST_START,
};
pub use worktree_ledger::{IsolatedWorkspace, WorktreeFacts};

#[cfg(test)]
pub(crate) use identity::agent_for_conversation as external_actor_for_test;

#[cfg(test)]
#[path = "orchestration/personal_deadline_tests.rs"]
mod personal_deadline_tests;

#[cfg(test)]
#[path = "orchestration/bind_defer_tests.rs"]
mod bind_defer_tests;

#[cfg(test)]
#[path = "orchestration/session_budget_tests.rs"]
mod session_budget_tests;

pub(crate) use stop_operations::personal_archive_ready;
