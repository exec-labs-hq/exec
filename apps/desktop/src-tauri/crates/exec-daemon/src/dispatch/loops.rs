//! Loop and Run operations backed by the unified local model.

#[path = "loops/mutations.rs"]
mod mutations;
#[path = "loops/queries.rs"]
mod queries;
#[path = "loops/reports.rs"]
mod reports;
#[path = "loops/runs.rs"]
mod runs;
#[path = "loops/schedule_list.rs"]
mod schedule_list;
#[path = "loops/schedules.rs"]
mod schedules;
#[path = "loops/support.rs"]
mod support;

use exec_domain::reliability::ServiceError;

use crate::dispatch::RequestContext;
use crate::services::Services;

pub(crate) use reports::write_terminal_run_reports;

pub(super) fn supports(name: &str) -> bool {
    matches!(
        name,
        "loop_archive"
            | "loop_get"
            | "loop_list"
            | "loop_save"
            | "run_acknowledge"
            | "run_delegation_status"
            | "loop_run_list"
            | "loop_run_get"
            | "run_list_workers"
            | "run_resume_wakes"
            | "loop_run_start"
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
        "loop_get" | "loop_run_list" | "loop_run_get" => {
            queries::dispatch(services, context, name, payload)
        }
        "loop_archive" => mutations::dispatch(services, context, name, payload),
        "loop_save" => schedules::dispatch(services, context, payload),
        "loop_list" => schedule_list::dispatch(services, context, payload),
        "loop_run_start" => runs::dispatch(services, context, payload),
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
    fn exposes_the_complete_loop_unary_inventory() {
        let expected = [
            "loop_archive",
            "loop_get",
            "loop_list",
            "loop_save",
            "run_acknowledge",
            "run_delegation_status",
            "loop_run_list",
            "loop_run_get",
            "run_list_workers",
            "run_resume_wakes",
            "loop_run_start",
        ];
        assert!(expected.iter().all(|name| supports(name)));
        assert!(!supports("loop_run_schedule"));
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
