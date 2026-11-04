//! Durable orchestration snapshots and local harness labels.

use exec_domain::reliability::ServiceError;
use serde::{Deserialize, Serialize};

use super::support::store_error;
use crate::dispatch::RequestContext;
use crate::services::Services;

#[path = "reads/delta.rs"]
mod delta;

pub(super) fn dispatch(
    services: &Services,
    context: &RequestContext,
    name: &str,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    match name {
        "orchestration_get_thread" => get_thread(services, context, decode(payload)?),
        "orchestration_list_active" => list_active(services, context),
        "orchestration_children_page" => children_page(services, context, decode(payload)?),
        "run_list_workers" => delta::list_workers(services, context, decode(payload)?),
        other => Err(super::super::support::unsupported(other)),
    }
}

fn children_page(
    services: &Services,
    context: &RequestContext,
    args: ChildrenPageArgs,
) -> Result<serde_json::Value, ServiceError> {
    to_json(
        &services
            .store
            .orchestration_children_page(
                &context.principal.user_id,
                &args.run_id,
                args.path.as_deref(),
                args.state.as_deref(),
                args.page,
                args.limit,
                services.now_ms(),
            )
            .map_err(store_error)?,
    )
}

fn get_thread(
    services: &Services,
    context: &RequestContext,
    args: ThreadArgs,
) -> Result<serde_json::Value, ServiceError> {
    to_json(
        &services
            .tasks
            .read_orchestration(
                &services.store,
                &context.principal.user_id,
                &args.thread_id,
                services.now_ms(),
            )
            .map_err(store_error)?,
    )
}

fn list_active(
    services: &Services,
    context: &RequestContext,
) -> Result<serde_json::Value, ServiceError> {
    to_json(
        &services
            .tasks
            .read_active_orchestrations(
                &services.store,
                &context.principal.user_id,
                services.now_ms(),
            )
            .map_err(store_error)?,
    )
}

fn decode<T: for<'de> Deserialize<'de>>(payload: serde_json::Value) -> Result<T, ServiceError> {
    super::super::support::decode(payload)
}

fn to_json<T: Serialize>(value: &T) -> Result<serde_json::Value, ServiceError> {
    super::super::support::to_json(value)
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct ThreadArgs {
    thread_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct ChildrenPageArgs {
    #[serde(alias = "runId")]
    run_id: String,
    #[serde(default, alias = "parent_path", alias = "parentPath")]
    path: Option<String>,
    #[serde(default)]
    state: Option<String>,
    #[serde(default)]
    page: Option<(i64, String)>,
    #[serde(default)]
    limit: Option<i64>,
}
