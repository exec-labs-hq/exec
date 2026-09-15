//! Durable orchestration snapshots and local harness labels.

use exec_domain::reliability::ServiceError;
use serde::{Deserialize, Serialize};

use super::support::store_error;
use crate::dispatch::RequestContext;
use crate::services::Services;

pub(super) fn dispatch(
    services: &Services,
    context: &RequestContext,
    name: &str,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    match name {
        "orchestration_get_thread" => get_thread(services, context, decode(payload)?),
        "orchestration_list_active" => list_active(services, context),
        "orchestration_thread_agents" => thread_agents(services, context),
        other => Err(super::super::support::unsupported(other)),
    }
}

fn get_thread(
    services: &Services,
    context: &RequestContext,
    args: ThreadArgs,
) -> Result<serde_json::Value, ServiceError> {
    to_json(
        &services
            .store
            .thread_orchestration(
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
            .store
            .active_orchestrations(&context.principal.user_id, services.now_ms())
            .map_err(store_error)?,
    )
}

fn thread_agents(
    services: &Services,
    context: &RequestContext,
) -> Result<serde_json::Value, ServiceError> {
    let agents: Vec<ThreadAgents> = services
        .store
        .thread_harness_usage(&context.principal.user_id)
        .map_err(store_error)?
        .into_iter()
        .map(|(thread_id, harness_ids)| ThreadAgents {
            thread_id,
            harness_ids,
        })
        .collect();
    to_json(&agents)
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

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ThreadAgents {
    thread_id: String,
    harness_ids: Vec<String>,
}
