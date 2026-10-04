//! Goal and Run operations backed by the unified local model.

#[path = "goals/files.rs"]
mod files;
#[path = "goals/mutations.rs"]
mod mutations;
#[path = "goals/plans.rs"]
mod plans;
#[cfg(test)]
#[path = "goals/plans_e2e_tests.rs"]
mod plans_e2e_tests;
#[path = "goals/queries.rs"]
mod queries;
#[path = "goals/reports.rs"]
mod reports;
#[path = "goals/reviews.rs"]
mod reviews;
#[path = "goals/runs.rs"]
mod runs;
#[path = "goals/schedule_list.rs"]
mod schedule_list;
#[path = "goals/scheduled.rs"]
mod scheduled;
#[path = "goals/schedules.rs"]
mod schedules;
#[path = "goals/support.rs"]
mod support;
#[path = "goals/tracking.rs"]
mod tracking;

use exec_domain::reliability::ServiceError;

use crate::dispatch::RequestContext;
use crate::services::Services;

pub(crate) use reports::write_terminal_run_reports;
pub(crate) use scheduled::pump_scheduled_run_jobs;

pub(super) fn supports(name: &str) -> bool {
    matches!(
        name,
        "goal_archive"
            | "goal_create"
            | "goal_get"
            | "goal_schedule_list"
            | "goal_set_schedule"
            | "goal_track_conversation"
            | "goal_update"
            | "plan_board_list"
            | "plan_file_read"
            | "review_plan_list"
            | "review_workspace_list"
            | "run_acknowledge"
            | "run_delegation_status"
            | "run_get"
            | "run_list"
            | "run_list_workers"
            | "run_read_journal"
            | "run_read_report"
            | "run_resume_wakes"
            | "run_start"
    )
}

pub(super) fn dispatch(
    services: &Services,
    context: &RequestContext,
    name: &str,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    if is_orchestration_run_operation(name) {
        return super::orchestration::dispatch(services, context, name, payload);
    }
    match name {
        "goal_get" | "run_get" | "run_list" => queries::dispatch(services, context, name, payload),
        "goal_archive" | "goal_create" | "goal_update" => {
            mutations::dispatch(services, context, name, payload)
        }
        "plan_board_list" | "plan_file_read" => plans::dispatch(services, context, name, payload),
        "review_plan_list" | "review_workspace_list" => {
            reviews::dispatch(services, context, name, payload)
        }
        "goal_set_schedule" => schedules::dispatch(services, context, payload),
        "goal_schedule_list" => schedule_list::dispatch(services, context, payload),
        "goal_track_conversation" => tracking::dispatch(services, context, payload),
        "run_start" => runs::dispatch(services, context, payload),
        "run_read_journal" | "run_read_report" => files::dispatch(services, context, name, payload),
        other => Err(super::support::unsupported(other)),
    }
}

fn is_orchestration_run_operation(name: &str) -> bool {
    matches!(
        name,
        "run_acknowledge" | "run_delegation_status" | "run_list_workers" | "run_resume_wakes"
    )
}

#[cfg(test)]
mod tests {
    use super::{is_orchestration_run_operation, supports};

    #[test]
    fn exposes_the_complete_goal_unary_inventory() {
        let expected = [
            "goal_archive",
            "goal_create",
            "goal_get",
            "goal_schedule_list",
            "goal_set_schedule",
            "goal_track_conversation",
            "goal_update",
            "plan_board_list",
            "plan_file_read",
            "review_plan_list",
            "review_workspace_list",
            "run_acknowledge",
            "run_delegation_status",
            "run_get",
            "run_list",
            "run_list_workers",
            "run_read_journal",
            "run_read_report",
            "run_resume_wakes",
            "run_start",
        ];
        assert!(expected.iter().all(|name| supports(name)));
        assert!(!supports("goal_run_schedule"));
    }

    #[test]
    fn run_operations_dispatch_without_legacy_aliases() {
        for operation in [
            "run_acknowledge",
            "run_resume_wakes",
            "run_delegation_status",
            "run_list_workers",
        ] {
            assert!(is_orchestration_run_operation(operation));
        }
        assert!(!is_orchestration_run_operation(
            "orchestration_start_worker"
        ));
    }
}
