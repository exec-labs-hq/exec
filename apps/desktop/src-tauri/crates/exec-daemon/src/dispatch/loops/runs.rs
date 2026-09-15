//! Loop Run admission, lifecycle, synchronization, and attention actions.

use exec_domain::event_sink::{EventScope, EventSink};
use exec_domain::reliability::ServiceError;
use exec_domain::store::loops::{Admission, SyncTarget};
use serde::Deserialize;

use super::support::{self, guard_loop, guard_run, session, store_error};
use super::views::StartOutcome;
use crate::dispatch::RequestContext;
use crate::services::Services;

pub(super) fn dispatch(
    services: &Services,
    context: &RequestContext,
    name: &str,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    match name {
        "exec_start_loop_run" => start(services, context, decode(payload)?),
        "exec_stop_loop_run" => stop(services, context, decode(payload)?),
        "exec_retry_loop_run" => retry_run(services, context, decode(payload)?),
        "exec_retry_loop_sync" => retry_sync(services, context, decode(payload)?),
        "exec_acknowledge_loop_attention" => acknowledge(services, context, decode(payload)?),
        other => Err(super::super::support::unsupported(other)),
    }
}

fn start(
    services: &Services,
    context: &RequestContext,
    args: StartArgs,
) -> Result<serde_json::Value, ServiceError> {
    let scope = session(&context.principal)?;
    guard_loop(services, &scope, &args.loop_id)?;
    if args.request_id.is_empty() || args.request_id.len() > 128 {
        return Err(support::invalid("That request could not be completed."));
    }
    let outcome = services
        .store
        .start_loop_run(
            &scope.user_id,
            &args.loop_id,
            &args.request_id,
            services.now_ms(),
        )
        .map_err(store_error)?;
    wake(services);
    to_json(&match outcome {
        Admission::Admitted(run_id) => StartOutcome {
            run_id: Some(run_id),
            admitted: true,
            reason_code: None,
        },
        Admission::Existing(run_id) => StartOutcome {
            run_id: Some(run_id),
            admitted: false,
            reason_code: Some("already_running".into()),
        },
        Admission::Skipped(reason) => StartOutcome {
            run_id: None,
            admitted: false,
            reason_code: Some(reason.as_str().into()),
        },
    })
}

fn stop(
    services: &Services,
    context: &RequestContext,
    args: VersionedRunArgs,
) -> Result<serde_json::Value, ServiceError> {
    let scope = session(&context.principal)?;
    guard_run(services, &scope, &args.run_id)?;
    let run = services
        .store
        .stop_loop_run(
            &scope.user_id,
            &args.run_id,
            args.expected_version,
            services.now_ms(),
        )
        .map_err(store_error)?;
    wake(services);
    to_json(&run)
}

fn retry_run(
    services: &Services,
    context: &RequestContext,
    args: VersionedRunArgs,
) -> Result<serde_json::Value, ServiceError> {
    let scope = session(&context.principal)?;
    guard_run(services, &scope, &args.run_id)?;
    let run = services
        .store
        .retry_loop_run(
            &scope.user_id,
            &args.run_id,
            args.expected_version,
            services.now_ms(),
        )
        .map_err(store_error)?;
    wake(services);
    to_json(&run)
}

fn retry_sync(
    services: &Services,
    context: &RequestContext,
    args: RetrySyncArgs,
) -> Result<serde_json::Value, ServiceError> {
    let scope = session(&context.principal)?;
    let target = match args.target.as_str() {
        "loop" => SyncTarget::Loop,
        "run" => SyncTarget::Run,
        _ => return Err(support::invalid("That request could not be completed.")),
    };
    match target {
        SyncTarget::Loop => guard_loop(services, &scope, &args.target_id)?,
        SyncTarget::Run => guard_run(services, &scope, &args.target_id)?,
    }
    services
        .store
        .retry_loop_sync(&scope.user_id, target, &args.target_id, services.now_ms())
        .map_err(store_error)?;
    wake(services);
    to_json(&())
}

fn acknowledge(
    services: &Services,
    context: &RequestContext,
    args: RunArgs,
) -> Result<serde_json::Value, ServiceError> {
    let scope = session(&context.principal)?;
    guard_run(services, &scope, &args.run_id)?;
    services
        .store
        .acknowledge_loop_attention(&scope.user_id, &args.run_id, services.now_ms())
        .map_err(store_error)?;
    services.events.publish(
        EventScope::Everyone,
        "exec://loops-changed",
        serde_json::Value::Null,
    );
    to_json(&())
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
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct StartArgs {
    loop_id: String,
    request_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct VersionedRunArgs {
    run_id: String,
    expected_version: i64,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct RetrySyncArgs {
    target: String,
    target_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct RunArgs {
    run_id: String,
}
