//! Durable Run records: conversation and terminal Runs, jobs, notices, and
//! reports. A Run may belong to a Loop, but nothing here depends on one.

mod artifact_materialization;
mod chat_admission;
mod records;
mod run_access;
mod run_admission_types;
mod run_job_activation;
mod run_jobs;
mod run_mutations;
mod run_notifications;
mod schedule_runtime_types;
mod terminal_admission;
mod terminal_reports;
mod types;

pub(crate) use chat_admission::{ensure_chat_run, ChatRunAdmission};
pub(crate) use records::{row_to_run, RUN_COLUMNS};
pub use run_admission_types::{LoopRunAdmission, LoopRunSkipReason};
pub use schedule_runtime_types::{ClaimedRunJob, OpenRunCondition, PausedCondition, RunNotice};
pub use terminal_admission::TerminalRunAdmission;
pub use terminal_reports::TerminalRunReport;
pub use types::{NewRun, RunCursor, RunListPage, RunRecord, RunTrigger};

#[cfg(test)]
#[path = "runs/run_job_activation_tests.rs"]
mod run_job_activation_tests;
