//! Worker recovery, stop, messaging, and parent-controlled run decisions.

use exec_domain::cloud_api::orchestration as cloud;
use exec_domain::orchestration::{self, events::notify_changed_with_sink};
use exec_domain::reliability::ServiceError;
use exec_domain::store::orchestration::{StopOperation, STOP_PLAN_STALE};
use serde::{Deserialize, Serialize};

use super::support::{active_org, limits_from, resolve_role, skill_body_for, store_error};
use crate::dispatch::RequestContext;
use crate::services::Services;

#[path = "lifecycle/delivery.rs"]
mod delivery;

pub(super) fn dispatch(
    services: &Services,
    context: &RequestContext,
    name: &str,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    match name {
        "orchestration_retry_worker" => retry_worker(services, context, decode(payload)?),
        "orchestration_stop_preview" => stop_preview(services, context, decode(payload)?),
        "orchestration_stop_scope" => stop_scope(services, context, decode(payload)?),
        "orchestration_stop_worker" => stop_worker(services, context, decode(payload)?),
        "orchestration_send_worker_message" => {
            delivery::send_worker_message(services, context, decode(payload)?)
        }
        "orchestration_report_worker" => {
            delivery::report_worker(services, context, decode(payload)?)
        }
        "orchestration_ask_parent" => delivery::ask_parent(services, context, decode(payload)?),
        "run_acknowledge" => acknowledge_run(services, context, decode(payload)?),
        "run_resume_wakes" => resume_wakes(services, context, decode(payload)?),
        "orchestration_record_plan_decision" => {
            record_plan_decision(services, context, decode(payload)?)
        }
        other => Err(super::super::support::unsupported(other)),
    }
}

fn retry_worker(
    services: &Services,
    context: &RequestContext,
    args: RetryArgs,
) -> Result<serde_json::Value, ServiceError> {
    let user_id = context.principal.user_id.clone();
    let organization_id = active_org(&context.principal)?;
    let scope = services
        .store
        .worker_scope(&user_id, &args.worker_id)
        .map_err(store_error)?
        .ok_or_else(worker_unavailable)?;
    let role =
        resolve_role(services, organization_id, &scope.role_id)?.ok_or_else(role_unavailable)?;
    let settings = services.runtime.block_on(cloud::get_settings(
        services.cloud.as_ref(),
        organization_id,
    ))?;
    let skill_body = skill_body_for(services, organization_id, role.skill_id.as_deref())?;
    to_json(
        &services.runtime.block_on(orchestration::retry_worker(
            services.events.as_ref(),
            services.harness.clone(),
            services.store.clone(),
            services.tasks.clone(),
            Some(
                services
                    .delegations
                    .issuer(context.principal.clone(), context.delegated_actor.clone()),
            ),
            user_id,
            args.worker_id,
            role,
            limits_from(settings),
            skill_body,
            args.candidate_position,
        ))?,
    )
}

fn stop_worker(
    services: &Services,
    context: &RequestContext,
    args: WorkerArgs,
) -> Result<serde_json::Value, ServiceError> {
    let worker_id = args.worker_id;
    services.runtime.block_on(orchestration::stop_worker(
        services.events.as_ref(),
        services.harness.clone(),
        services.store.clone(),
        services.ptys.clone(),
        context.principal.user_id.clone(),
        worker_id.clone(),
    ))?;
    if let Some(scope) = services
        .store
        .worker_scope(&context.principal.user_id, &worker_id)
        .map_err(store_error)?
    {
        services
            .delegations
            .revoke_worker(&worker_id, scope.generation);
    }
    super::delegation::pump_queue(services, context);
    pump_stop_operations(services);
    to_json(&())
}

fn stop_preview(
    services: &Services,
    context: &RequestContext,
    args: WorkerArgs,
) -> Result<serde_json::Value, ServiceError> {
    let preview = services
        .store
        .stop_preview(&context.principal.user_id, &args.worker_id)
        .map_err(store_error)?;
    to_json(&preview)
}

fn stop_scope(
    services: &Services,
    context: &RequestContext,
    args: StopScopeArgs,
) -> Result<serde_json::Value, ServiceError> {
    let started = services
        .store
        .begin_stop_operation(
            &context.principal.user_id,
            &args.worker_id,
            &args.tree_version,
            services.now_ms(),
        )
        .map_err(stop_start_error)?;
    // The accepted intent is the durable user-visible boundary.  Return it
    // before the bounded executor runs so every reader can project `stopping`
    // from the operation rather than jumping optimistically from working to
    // stopped.  The daemon-owned wake scheduler pumps this operation even if
    // the requester disconnects or the process restarts.
    notify_changed_with_sink(services.events.as_ref(), &started.operation.thread_id);
    to_json(&started)
}

/// Complete accepted stop operations in durable target order.
///
/// The operation exists before this loop begins.  That makes an interrupt or
/// daemon restart a retry, rather than a lost cancellation.  It is deliberately
/// serial: shared worktree teardown is safer and easier to audit one worker at
/// a time than through a burst of concurrent interrupts.
pub(crate) fn pump_stop_operations(services: &Services) {
    let operations = match services.store.pending_stop_operations() {
        Ok(operations) => operations,
        Err(_) => {
            eprintln!("[execd] durable stop operation sweep failed");
            return;
        }
    };
    for operation in operations {
        execute_stop_operation(services, &operation);
    }
}

fn execute_stop_operation(services: &Services, operation: &StopOperation) {
    for target in &operation.targets {
        let scope = match services
            .store
            .worker_scope(&operation.user_id, &target.worker_id)
        {
            Ok(Some(scope)) => scope,
            Ok(None) => continue,
            Err(_) => {
                eprintln!("[execd] durable stop target lookup failed");
                continue;
            }
        };
        if scope.generation != target.generation
            || !matches!(scope.attempt_state.as_str(), "admitting" | "running")
        {
            continue;
        }
        // Revoke before the bounded runtime close so a worker cannot issue a
        // later durable command during the cancellation grace period.
        services
            .delegations
            .revoke_worker(&target.worker_id, target.generation);
        if let Err(error) = services.runtime.block_on(orchestration::stop_worker(
            services.events.as_ref(),
            services.harness.clone(),
            services.store.clone(),
            services.ptys.clone(),
            operation.user_id.clone(),
            target.worker_id.clone(),
        )) {
            eprintln!(
                "[execd] durable stop target teardown failed: {}",
                error.code
            );
        }
    }
    match services
        .store
        .complete_stop_operation(&operation.operation_id, services.now_ms())
    {
        Ok(true) => notify_changed_with_sink(services.events.as_ref(), &operation.thread_id),
        Ok(false) => {}
        Err(_) => eprintln!("[execd] durable stop operation completion failed"),
    }
}

fn stop_start_error(error: String) -> ServiceError {
    if error == STOP_PLAN_STALE {
        ServiceError::new(
            STOP_PLAN_STALE,
            "The work changed. Review the current affected work before stopping.",
            true,
        )
    } else {
        store_error(error)
    }
}

fn acknowledge_run(
    services: &Services,
    context: &RequestContext,
    args: AcknowledgeArgs,
) -> Result<serde_json::Value, ServiceError> {
    let acknowledged = services
        .store
        .acknowledge_run(&context.principal.user_id, &args.run_id, services.now_ms())
        .map_err(store_error)?;
    if acknowledged {
        notify_changed_with_sink(services.events.as_ref(), &args.thread_id);
    }
    to_json(&acknowledged)
}

/// A person approved another batch of autonomous progress.
///
/// Scoped through `worker_scope`-style ownership by reading the run under the
/// caller's user id: a run somebody else owns must not be resumable, or the
/// human gate would be no gate at all.
fn resume_wakes(
    services: &Services,
    context: &RequestContext,
    args: AcknowledgeArgs,
) -> Result<serde_json::Value, ServiceError> {
    if !services
        .store
        .run_belongs_to(&context.principal.user_id, &args.run_id)
        .map_err(store_error)?
    {
        return Err(ServiceError::new(
            "run_unavailable",
            "That run is unavailable.",
            false,
        ));
    }
    let resumed = services
        .store
        .resume_parent_wakes(&args.run_id, services.now_ms())
        .map_err(store_error)?;
    if resumed {
        notify_changed_with_sink(services.events.as_ref(), &args.thread_id);
        // Continue is an explicit approval for another bounded batch. Run a
        // pass now so a Goal whose parent disappeared starts recovery without
        // waiting for the next heartbeat.
        super::wake::pump_wakes(services);
    }
    to_json(&resumed)
}

fn record_plan_decision(
    services: &Services,
    context: &RequestContext,
    args: PlanDecisionArgs,
) -> Result<serde_json::Value, ServiceError> {
    if !is_plan_decision(&args.decision) {
        return Err(ServiceError::new(
            "invalid_request",
            "That is not a plan decision.",
            false,
        ));
    }
    if !is_decision_author(&args.decided_by) {
        return Err(ServiceError::new(
            "invalid_request",
            "That is not a valid decision author.",
            false,
        ));
    }
    services
        .store
        .record_plan_decision(
            &context.principal.user_id,
            &args.run_id,
            args.plan_id.as_deref(),
            &args.decision,
            &args.decided_by,
            args.skip_reason.as_deref(),
            services.now_ms(),
        )
        .map_err(store_error)?;
    notify_changed_with_sink(services.events.as_ref(), &args.thread_id);
    to_json(&())
}

fn worker_unavailable() -> ServiceError {
    ServiceError::new("worker_unavailable", "That worker is unavailable.", false)
}

fn role_unavailable() -> ServiceError {
    ServiceError::new("role_unavailable", "That role is unavailable.", false)
}

fn is_plan_decision(value: &str) -> bool {
    matches!(value, "confirmed" | "skipped")
}

fn is_decision_author(value: &str) -> bool {
    matches!(value, "parent" | "user")
}

fn decode<T: for<'de> Deserialize<'de>>(payload: serde_json::Value) -> Result<T, ServiceError> {
    super::super::support::decode(payload)
}

fn to_json<T: Serialize>(value: &T) -> Result<serde_json::Value, ServiceError> {
    super::super::support::to_json(value)
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct RetryArgs {
    worker_id: String,
    candidate_position: i64,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct WorkerArgs {
    worker_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct StopScopeArgs {
    worker_id: String,
    tree_version: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct AcknowledgeArgs {
    run_id: String,
    thread_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct PlanDecisionArgs {
    run_id: String,
    thread_id: String,
    plan_id: Option<String>,
    decision: String,
    decided_by: String,
    skip_reason: Option<String>,
}

#[cfg(test)]
mod tests {
    use super::{is_decision_author, is_plan_decision};

    #[test]
    fn accepts_only_the_durable_plan_decision_values() {
        assert!(is_plan_decision("confirmed"));
        assert!(is_plan_decision("skipped"));
        assert!(!is_plan_decision("approved"));
        assert!(is_decision_author("parent"));
        assert!(is_decision_author("user"));
        assert!(!is_decision_author("worker"));
    }
}
