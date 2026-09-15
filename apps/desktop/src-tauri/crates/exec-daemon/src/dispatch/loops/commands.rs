//! Routes one Loop operation to its focused implementation module.

use exec_domain::reliability::ServiceError;

use super::{definitions, queries, reports, runs};
use crate::dispatch::RequestContext;
use crate::services::Services;

pub(super) fn dispatch(
    services: &Services,
    context: &RequestContext,
    name: &str,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    match name {
        "exec_list_loops"
        | "exec_get_loop"
        | "exec_list_loop_runs"
        | "exec_list_loop_workspaces"
        | "exec_loop_diagnostics" => queries::dispatch(services, context, name, payload),
        "exec_create_loop" | "exec_update_loop" | "exec_delete_loop" => {
            definitions::dispatch(services, context, name, payload)
        }
        "exec_start_loop_run"
        | "exec_stop_loop_run"
        | "exec_retry_loop_run"
        | "exec_retry_loop_sync"
        | "exec_acknowledge_loop_attention" => runs::dispatch(services, context, name, payload),
        "exec_open_loop_run" | "exec_read_loop_run_report" => {
            reports::dispatch(services, context, name, payload)
        }
        other => Err(super::super::support::unsupported(other)),
    }
}
