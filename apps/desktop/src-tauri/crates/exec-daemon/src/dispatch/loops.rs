//! Authenticated unary operations for durable Loops.
//!
//! Scheduling and workers are started during daemon boot. This area only
//! exposes their durable state and wakes that single runtime after a mutation.

#[path = "loops/commands.rs"]
mod commands;
#[path = "loops/definitions.rs"]
mod definitions;
#[path = "loops/queries.rs"]
mod queries;
#[path = "loops/reports.rs"]
mod reports;
#[path = "loops/runs.rs"]
mod runs;
#[path = "loops/support.rs"]
mod support;
#[path = "loops/views.rs"]
mod views;

use exec_domain::reliability::ServiceError;

use crate::dispatch::RequestContext;
use crate::services::Services;

pub(super) fn supports(name: &str) -> bool {
    matches!(
        name,
        "exec_acknowledge_loop_attention"
            | "exec_create_loop"
            | "exec_delete_loop"
            | "exec_get_loop"
            | "exec_list_loop_runs"
            | "exec_list_loop_workspaces"
            | "exec_list_loops"
            | "exec_loop_diagnostics"
            | "exec_open_loop_run"
            | "exec_read_loop_run_report"
            | "exec_retry_loop_run"
            | "exec_retry_loop_sync"
            | "exec_start_loop_run"
            | "exec_stop_loop_run"
            | "exec_update_loop"
    )
}

pub(super) fn dispatch(
    services: &Services,
    context: &RequestContext,
    name: &str,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    commands::dispatch(services, context, name, payload)
}

#[cfg(test)]
mod tests {
    use super::supports;

    #[test]
    fn exposes_the_complete_loops_unary_inventory() {
        let expected = [
            "exec_acknowledge_loop_attention",
            "exec_create_loop",
            "exec_delete_loop",
            "exec_get_loop",
            "exec_list_loop_runs",
            "exec_list_loop_workspaces",
            "exec_list_loops",
            "exec_loop_diagnostics",
            "exec_open_loop_run",
            "exec_read_loop_run_report",
            "exec_retry_loop_run",
            "exec_retry_loop_sync",
            "exec_start_loop_run",
            "exec_stop_loop_run",
            "exec_update_loop",
        ];
        assert!(expected.iter().all(|name| supports(name)));
        assert!(!supports("exec_loop_live_updates"));
        assert!(!supports("storage_usage"));
    }
}
