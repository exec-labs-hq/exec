//! Durable Run records: conversation and terminal Runs and their
//! reports. A Run may belong to a Loop, but nothing here depends on one.

mod artifact_materialization;
mod chat_admission;
mod records;
mod run_access;
mod run_admission_types;
mod run_mutations;
mod terminal_admission;
mod terminal_reports;
mod types;

pub use chat_admission::PERSONAL_CHAT_ENDED;
pub(crate) use chat_admission::{ensure_chat_run, ChatRunAdmission};
pub(crate) use records::{parse_outcome, row_to_run, RUN_COLUMNS};
pub use run_admission_types::{LoopRunAdmission, LoopRunSkipReason};
pub use terminal_admission::TerminalRunAdmission;
pub use terminal_reports::TerminalRunReport;
pub use types::{NewRun, RunCursor, RunListItem, RunListPage, RunRecord, RunTrigger};

#[cfg(test)]
#[path = "runs/personal_admission_tests.rs"]
mod personal_admission_tests;
