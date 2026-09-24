//! Durable Goal and Run records.
//!
//! SQLite owns indexed state and admission invariants.
//! The append-only Run journal remains beneath the repository exec tree.

mod admission;
mod artifact_materialization;
mod board;
mod conversation_tracking;
mod definition_materialization;
mod goal_creation;
mod manual_admission;
mod mutations;
mod projection_claim;
mod projection_index;
mod projection_outbox;
mod projection_outbox_drain;
mod projection_payload;
mod projections;
mod run_access;
mod run_admission_types;
mod run_job_activation;
mod run_jobs;
mod run_mutations;
mod run_notifications;
mod runs;
mod schedule;
mod schedule_admission;
mod schedule_availability;
mod schedule_decisions;
mod schedule_definition;
mod schedule_definition_types;
mod schedule_listing;
mod schedule_mutations;
mod schedule_runtime_types;
mod terminal_admission;
mod terminal_reports;
mod types;

pub(crate) use crate::goal::schedule::{Schedule, ScheduleState};
pub(crate) use admission::{ensure_chat_goal, ensure_chat_run, ChatRunAdmission};
pub use conversation_tracking::TrackedConversationGoal;
pub(crate) use projection_outbox::{
    archive_repository_goals_and_enqueue_in_transaction,
    enqueue_goal_projection_by_id_in_transaction, enqueue_goal_projection_in_transaction,
    enqueue_run_projection_by_id_in_transaction, enqueue_run_projection_in_transaction,
};
pub use projection_outbox::{ClaimedGoalProjection, GoalProjectionTarget};
pub use projection_outbox_drain::GOAL_PROJECTION_LEASE_MS;
pub use projections::{
    GoalProjection, GoalScheduleDecision, RunCreatedCursor, RunOpenLocation, RunQueueDepths,
    RunReportSources,
};
pub use run_admission_types::{GoalRunAdmission, GoalRunSkipReason};
pub use schedule_definition_types::GoalScheduleDefinition;
pub use schedule_runtime_types::{ClaimedRunJob, OpenRunCondition, RunNotice};
pub use terminal_admission::TerminalRunAdmission;
pub use terminal_reports::TerminalRunReport;
pub use types::{
    CreateGoal, CreateScheduledGoal, GoalBoardPage, GoalCard, GoalCursor, GoalDetail, GoalOrigin,
    GoalPatch, GoalPriority, GoalRecord, GoalRunCursor, GoalSchedule, GoalScheduleAdmission,
    GoalScheduleSkipReason, GoalScheduleUpdate, MissedGoalOccurrence, NewRun, RunListPage,
    RunRecord, RunTrigger,
};

#[cfg(test)]
#[path = "goals/goal_creation_tests.rs"]
mod goal_creation_tests;
#[cfg(test)]
#[path = "goals/mutation_tests.rs"]
mod mutation_tests;
#[cfg(test)]
#[path = "goals/run_job_activation_tests.rs"]
mod run_job_activation_tests;
#[cfg(test)]
#[path = "goals/schedule_admission_tests.rs"]
mod schedule_admission_tests;
#[cfg(test)]
#[path = "goals/schedule_definition_tests.rs"]
mod schedule_definition_tests;
#[cfg(test)]
#[path = "goals/schedule_duration_tests.rs"]
mod schedule_duration_tests;
#[cfg(test)]
#[path = "goals/schedule_listing_tests.rs"]
mod schedule_listing_tests;
#[cfg(test)]
#[path = "goals/schedule_runtime_tests.rs"]
mod schedule_runtime_tests;
#[cfg(test)]
#[path = "goals/schedule_tests.rs"]
mod schedule_tests;
#[cfg(test)]
#[path = "goals/store_reconstruction_tests.rs"]
mod store_reconstruction_tests;
#[cfg(test)]
mod tests;
