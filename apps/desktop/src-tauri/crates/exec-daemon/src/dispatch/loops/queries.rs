//! Read-only Loop projections and diagnostics.

use exec_domain::reliability::ServiceError;
use exec_domain::store::loops::{LoopWorkspaceEntry, RunCursor};
use serde::Deserialize;

use super::support::{guard_loop, session, store_error, viewer};
use super::views::{self, LoopView};
use crate::dispatch::RequestContext;
use crate::services::Services;

pub(super) fn dispatch(
    services: &Services,
    context: &RequestContext,
    name: &str,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    match name {
        "exec_list_loops" => list_loops(services, context),
        "exec_get_loop" => get_loop(services, context, decode(payload)?),
        "exec_list_loop_runs" => list_runs(services, context, decode(payload)?),
        "exec_list_loop_workspaces" => list_workspaces(services, context),
        "exec_loop_diagnostics" => {
            to_json(&views::diagnostics(services, &context.principal.user_id)?)
        }
        other => Err(super::super::support::unsupported(other)),
    }
}

fn list_loops(
    services: &Services,
    context: &RequestContext,
) -> Result<serde_json::Value, ServiceError> {
    let Some(scope) = viewer(&context.principal) else {
        return to_json(&Vec::<LoopView>::new());
    };
    let records = services
        .store
        .list_loops(&scope.user_id, &scope.organization_id)
        .map_err(store_error)?;
    let details = services
        .store
        .loop_index_details(&scope.user_id, &scope.organization_id)
        .map_err(store_error)?;
    let views: Vec<_> = records
        .into_iter()
        .map(|record| {
            views::assemble(
                record.clone(),
                details.get(&record.id).cloned().unwrap_or_default(),
            )
        })
        .collect();
    to_json(&views)
}

fn get_loop(
    services: &Services,
    context: &RequestContext,
    args: LoopArgs,
) -> Result<serde_json::Value, ServiceError> {
    let scope = session(&context.principal)?;
    guard_loop(services, &scope, &args.loop_id)?;
    let record = services
        .store
        .get_loop(&scope.user_id, &args.loop_id)
        .map_err(store_error)?
        .ok_or_else(|| ServiceError::new("not_found", "That Loop is unavailable.", false))?;
    to_json(&views::view(services, record)?)
}

fn list_runs(
    services: &Services,
    context: &RequestContext,
    args: ListRunsArgs,
) -> Result<serde_json::Value, ServiceError> {
    let scope = session(&context.principal)?;
    guard_loop(services, &scope, &args.loop_id)?;
    let cursor = match (args.after_created_at_ms, args.after_run_id) {
        (Some(created_at_ms), Some(id)) if id.len() <= 128 => Some(RunCursor { created_at_ms, id }),
        (None, None) => None,
        _ => {
            return Err(super::support::invalid(
                "That request could not be completed.",
            ))
        }
    };
    to_json(
        &services
            .store
            .list_loop_runs(
                &scope.user_id,
                &args.loop_id,
                args.limit.unwrap_or(50),
                cursor,
            )
            .map_err(store_error)?,
    )
}

fn list_workspaces(
    services: &Services,
    context: &RequestContext,
) -> Result<serde_json::Value, ServiceError> {
    let Some(scope) = viewer(&context.principal) else {
        return to_json(&Vec::<LoopWorkspaceEntry>::new());
    };
    to_json(
        &services
            .store
            .list_loop_workspaces(&scope.user_id, &scope.organization_id)
            .map_err(store_error)?,
    )
}

fn decode<T: for<'de> Deserialize<'de>>(payload: serde_json::Value) -> Result<T, ServiceError> {
    super::super::support::decode(payload)
}

fn to_json<T: serde::Serialize>(value: &T) -> Result<serde_json::Value, ServiceError> {
    super::super::support::to_json(value)
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct LoopArgs {
    loop_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct ListRunsArgs {
    loop_id: String,
    limit: Option<i64>,
    after_created_at_ms: Option<i64>,
    after_run_id: Option<String>,
}
