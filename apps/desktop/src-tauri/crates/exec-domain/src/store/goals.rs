//! Durable Goal (Loop) records and their schedules.
//!
//! SQLite owns indexed state and admission invariants.
//! The append-only Run journal remains beneath the repository exec tree.

mod definition_materialization;
mod goal_creation;
mod goal_rows;
mod goal_runs;
mod manual_admission;
mod mutations;
#[cfg(test)]
mod run_fixtures;
mod schedule;
mod schedule_admission;
mod schedule_availability;
mod schedule_decisions;
mod schedule_definition;
mod schedule_definition_types;
mod schedule_listing;
mod schedule_mutations;
mod types;

pub(crate) use crate::goal::schedule::{Schedule, ScheduleState};
pub(crate) use mutations::archive_repository_goals_in_transaction;
pub use schedule_definition_types::GoalScheduleDefinition;
pub use types::{
    CreateGoal, CreateScheduledGoal, GoalDetail, GoalRecord, GoalSchedule, GoalScheduleAdmission,
    GoalScheduleSkipReason, GoalScheduleUpdate, MissedGoalOccurrence,
};

#[cfg(test)]
#[path = "goals/goal_creation_tests.rs"]
mod goal_creation_tests;
#[cfg(test)]
#[path = "goals/mutation_tests.rs"]
mod mutation_tests;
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
