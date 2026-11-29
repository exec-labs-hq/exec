//! Durable Loop (Loop) records and their schedules.
//!
//! SQLite owns indexed state and admission invariants.
//! The append-only Run journal remains beneath the repository exec tree.

mod account_health;
mod account_jobs;
pub mod achieved_archive;
mod agent_view;
mod attached_plan;
mod close_failure;
mod close_failure_conditions;
mod configuration;
mod continuation;
mod definition_materialization;
mod engine_queries;
mod events;
mod lineage;
mod live_queries;
mod loop_creation;
mod loop_rows;
mod loop_runs;
mod manual_admission;
pub mod mcp_grants;
mod mutations;
mod pause;
mod pause_notice;
mod pursuit;
mod pursuit_launch;
mod report;
mod report_settle;
mod report_types;
mod resume;
#[cfg(test)]
mod run_fixtures;
mod run_insert;
mod run_job_activation;
mod run_job_types;
mod run_jobs;
mod run_notifications;
mod run_page;
mod sandbox_runs;
mod schedule;
mod schedule_admission;
mod schedule_availability;
mod schedule_decisions;
mod schedule_definition;
mod schedule_definition_types;
mod schedule_due;
mod schedule_listing;
mod schedule_mutations;
mod types;
mod unreported;
mod workspace;

pub(crate) use crate::loops::schedule::{Schedule, ScheduleState};
pub use account_health::RunHealthCursor;
pub use agent_view::{HistoryPursuit, LoopStatus, DEFAULT_HISTORY, MAX_HISTORY};
pub(crate) use close_failure::CloseAttempt;
pub use configuration::SaveDefinition;
pub use engine_queries::{OverdueRun, RunLaunch, UnclosedRun};
pub use live_queries::{AwaitingReport, RunHealth};
pub use mcp_grants::{LoopMcpGrant, LoopMcpTransport, SandboxExportState, UpsertLoopMcpGrant};
pub(crate) use mutations::archive_repository_loops_in_transaction;
pub(in crate::store) use pause::pause_run;
pub use pause::PauseOutcome;
pub use pause_notice::{notice_body, paused_condition_notification};
pub use report_types::{Accepted, NextStep, ReportOutcome, ReportRequest, ReportedRun};
pub use run_job_types::{ClaimedRunJob, OpenRunCondition, PausedCondition};
pub use run_page::{PageResume, RunPage};
pub use schedule_definition_types::LoopDefinition;
pub use schedule_due::DueLoops;
pub use types::{
    CreateLoop, CreateUnscheduledLoop, LoopDetail, LoopRecord, LoopSchedule, LoopScheduleAdmission,
    LoopScheduleSkipReason, LoopScheduleUpdate, MissedLoopOccurrence,
};
pub use unreported::UnreportedOutcome;

#[cfg(test)]
#[path = "loops/agent_view_tests.rs"]
mod agent_view_tests;
#[cfg(test)]
#[path = "loops/engine_queries_tests.rs"]
mod engine_queries_tests;
#[cfg(test)]
#[path = "loops/loop_creation_tests.rs"]
mod loop_creation_tests;
#[cfg(test)]
#[path = "loops/mutation_tests.rs"]
mod mutation_tests;
#[cfg(test)]
#[path = "loops/pause_fixtures.rs"]
mod pause_fixtures;
#[cfg(test)]
#[path = "loops/pause_reconcile_tests.rs"]
mod pause_reconcile_tests;
#[cfg(test)]
#[path = "loops/pause_tests.rs"]
mod pause_tests;
#[cfg(test)]
mod report_fixtures;
#[cfg(test)]
#[path = "loops/report_refusal_tests.rs"]
mod report_refusal_tests;
#[cfg(test)]
#[path = "loops/report_tests.rs"]
mod report_tests;
#[cfg(test)]
#[path = "loops/resume_tests.rs"]
mod resume_tests;
#[cfg(test)]
#[path = "loops/run_job_activation_tests.rs"]
mod run_job_activation_tests;
#[cfg(test)]
#[path = "loops/run_page_tests.rs"]
mod run_page_tests;
#[cfg(test)]
#[path = "loops/schedule_admission_tests.rs"]
mod schedule_admission_tests;
#[cfg(test)]
#[path = "loops/schedule_definition_tests.rs"]
mod schedule_definition_tests;
#[cfg(test)]
#[path = "loops/schedule_due_tests.rs"]
mod schedule_due_tests;
#[cfg(test)]
#[path = "loops/schedule_duration_tests.rs"]
mod schedule_duration_tests;
#[cfg(test)]
#[path = "loops/schedule_listing_tests.rs"]
mod schedule_listing_tests;
#[cfg(test)]
#[path = "loops/schedule_runtime_tests.rs"]
mod schedule_runtime_tests;
#[cfg(test)]
#[path = "loops/schedule_tests.rs"]
mod schedule_tests;
#[cfg(test)]
#[path = "loops/settings_tests.rs"]
mod settings_tests;
#[cfg(test)]
#[path = "loops/store_reconstruction_tests.rs"]
mod store_reconstruction_tests;
#[cfg(test)]
mod tests;
#[cfg(test)]
#[path = "loops/unreported_tests.rs"]
mod unreported_tests;

#[cfg(test)]
#[path = "loops/live_queries_tests.rs"]
mod live_queries_tests;

#[cfg(test)]
#[path = "loops/configuration_tests.rs"]
mod configuration_tests;

#[cfg(test)]
#[path = "loops/attached_plan_tests.rs"]
mod attached_plan_tests;

#[cfg(test)]
#[path = "loops/plan_completion_tests.rs"]
mod plan_completion_tests;

#[cfg(test)]
#[path = "loops/agent_view_frozen_tests.rs"]
mod agent_view_frozen_tests;

mod project_delete;

#[cfg(test)]
#[path = "loops/resume_input_tests.rs"]
mod resume_input_tests;

#[cfg(test)]
#[path = "loops/mcp_grants_tests.rs"]
mod mcp_grants_tests;
