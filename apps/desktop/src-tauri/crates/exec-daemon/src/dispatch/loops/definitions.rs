//! Loop creation, edit, and deletion.

use chrono::Utc;
use exec_domain::loops::schedule::{self, ResolvedSchedule};
use exec_domain::reliability::ServiceError;
use exec_domain::store::loops::{LoopPatch, LoopState, LoopType, NewLoop, Schedule};
use serde::Deserialize;

use super::support::{self, guard_loop, session, store_error, LoopDefinitionInput};
use super::views;
use crate::dispatch::RequestContext;
use crate::services::Services;

pub(super) fn dispatch(
    services: &Services,
    context: &RequestContext,
    name: &str,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    match name {
        "exec_create_loop" => create(services, context, decode(payload)?),
        "exec_update_loop" => update(services, context, decode(payload)?),
        "exec_delete_loop" => delete(services, context, decode(payload)?),
        other => Err(super::super::support::unsupported(other)),
    }
}

fn create(
    services: &Services,
    context: &RequestContext,
    args: DefinitionArgs,
) -> Result<serde_json::Value, ServiceError> {
    let scope = session(&context.principal)?;
    let (loop_type, schedule) = support::validate(&args.definition)?;
    let record = services
        .store
        .create_loop(
            &scope.user_id,
            &NewLoop {
                id: format!("loop_{}", uuid::Uuid::new_v4()),
                organization_id: scope.organization_id,
                project_id: args.definition.project_id,
                name: args.definition.name.trim().to_owned(),
                objective: args.definition.objective.trim().to_owned(),
                loop_type,
                schedule: schedule.clone(),
                max_run_seconds: args.definition.max_run_seconds,
                next_due_at_ms: next_due(&loop_type, &schedule),
            },
            services.now_ms(),
        )
        .map_err(store_error)?;
    wake(services);
    to_json(&views::view(services, record)?)
}

fn update(
    services: &Services,
    context: &RequestContext,
    args: UpdateArgs,
) -> Result<serde_json::Value, ServiceError> {
    let scope = session(&context.principal)?;
    guard_loop(services, &scope, &args.loop_id)?;
    let (loop_type, schedule) = support::validate(&args.definition)?;
    let state = support::state(args.state.as_deref())?;
    let next_due_at_ms = match (&schedule, state) {
        (_, Some(LoopState::Paused)) => Some(None),
        (Some(schedule), _) => Some(
            ResolvedSchedule::parse(schedule)
                .ok()
                .and_then(|resolved| resolved.next_after(Utc::now()))
                .map(schedule::to_ms),
        ),
        (None, _) => None,
    };
    let patch = LoopPatch {
        loop_type: Some(loop_type),
        name: Some(args.definition.name.trim().to_owned()),
        objective: Some(args.definition.objective.trim().to_owned()),
        state,
        schedule,
        max_run_seconds: Some(args.definition.max_run_seconds),
        next_due_at_ms,
    };
    let record = services
        .store
        .update_loop(
            &scope.user_id,
            &args.loop_id,
            args.expected_version,
            &patch,
            services.now_ms(),
        )
        .map_err(store_error)?;
    wake(services);
    to_json(&views::view(services, record)?)
}

fn delete(
    services: &Services,
    context: &RequestContext,
    args: VersionedLoopArgs,
) -> Result<serde_json::Value, ServiceError> {
    let scope = session(&context.principal)?;
    guard_loop(services, &scope, &args.loop_id)?;
    services
        .store
        .delete_loop(
            &scope.user_id,
            &args.loop_id,
            args.expected_version,
            services.now_ms(),
        )
        .map_err(store_error)?;
    wake(services);
    to_json(&())
}

fn next_due(loop_type: &LoopType, schedule: &Option<Schedule>) -> Option<i64> {
    match (loop_type, schedule) {
        (LoopType::Scheduled, Some(schedule)) => ResolvedSchedule::parse(schedule)
            .ok()
            .and_then(|resolved| resolved.next_after(Utc::now()))
            .map(schedule::to_ms),
        _ => None,
    }
}

fn wake(services: &Services) {
    services.loop_runtime.wake();
}

fn decode<T: for<'de> Deserialize<'de>>(payload: serde_json::Value) -> Result<T, ServiceError> {
    super::super::support::decode(payload)
}

fn to_json<T: serde::Serialize>(value: &T) -> Result<serde_json::Value, ServiceError> {
    super::super::support::to_json(value)
}

#[derive(Deserialize)]
struct DefinitionArgs {
    definition: LoopDefinitionInput,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct UpdateArgs {
    loop_id: String,
    expected_version: i64,
    definition: LoopDefinitionInput,
    state: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct VersionedLoopArgs {
    loop_id: String,
    expected_version: i64,
}
