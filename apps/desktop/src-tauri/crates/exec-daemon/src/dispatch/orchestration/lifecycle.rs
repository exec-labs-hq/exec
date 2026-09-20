//! Worker recovery, stop, messaging, and parent-controlled run decisions.

use exec_domain::cloud_api::orchestration as cloud;
use exec_domain::harness_host::runtime::send_conversation_text;
use exec_domain::orchestration::{self, events::notify_changed_with_sink};
use exec_domain::reliability::ServiceError;
use serde::{Deserialize, Serialize};

use super::support::{active_org, limits_from, resolve_role, skill_body_for, store_error};
use crate::dispatch::RequestContext;
use crate::services::Services;

pub(super) fn dispatch(
    services: &Services,
    context: &RequestContext,
    name: &str,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    match name {
        "orchestration_retry_worker" => retry_worker(services, context, decode(payload)?),
        "orchestration_stop_worker" => stop_worker(services, context, decode(payload)?),
        "orchestration_send_worker_message" => {
            send_worker_message(services, context, decode(payload)?)
        }
        "orchestration_report_worker" => report_worker(services, context, decode(payload)?),
        "orchestration_ask_parent" => ask_parent(services, context, decode(payload)?),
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
    to_json(&())
}

fn send_worker_message(
    services: &Services,
    context: &RequestContext,
    args: SendMessageArgs,
) -> Result<serde_json::Value, ServiceError> {
    let user_id = context.principal.user_id.clone();
    let scope = services
        .store
        .worker_scope(&user_id, &args.worker_id)
        .map_err(store_error)?
        .ok_or_else(worker_unavailable)?;
    let conversation_id = scope.conversation_id.ok_or_else(|| {
        ServiceError::new(
            "worker_not_ready",
            "This worker cannot receive a message right now.",
            true,
        )
    })?;
    services.runtime.block_on(send_conversation_text(
        services.harness.clone(),
        services.tasks.clone(),
        user_id,
        conversation_id,
        attributed_parent_message(&args.text),
        None,
    ))?;
    notify_changed_with_sink(services.events.as_ref(), &scope.thread_id);
    to_json(&())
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

/// Mark a parent's message so the worker never mistakes it for the person.
///
/// The message is delivered on the same channel a human types into. Without
/// attribution, a worker cannot tell an orchestrating chat from its user, and
/// neither can anyone reading the transcript afterwards.
fn attributed_parent_message(text: &str) -> String {
    format!("{PARENT_MESSAGE_PREFIX}\n\n{}", text.trim())
}

const PARENT_MESSAGE_PREFIX: &str = "[from parent chat]";

fn report_worker(
    services: &Services,
    context: &RequestContext,
    args: ReportArgs,
) -> Result<serde_json::Value, ServiceError> {
    let scope = services
        .store
        .worker_scope(&context.principal.user_id, &args.worker_id)
        .map_err(store_error)?
        .ok_or_else(worker_unavailable)?;
    if scope.generation != args.generation {
        return Err(ServiceError::new(
            "stale_generation",
            "That report is for an older attempt and was ignored.",
            false,
        ));
    }
    let key = exec_domain::store::orchestration::mailbox_key(
        "report",
        &args.worker_id,
        args.generation,
        &args.summary,
    );
    let sequence = services
        .store
        .mailbox_append(
            &args.worker_id,
            args.generation,
            "report",
            &args.summary,
            &key,
            services.now_ms(),
        )
        .map_err(store_error)?;
    notify_changed_with_sink(services.events.as_ref(), &scope.thread_id);
    to_json(&serde_json::json!({ "sequence": sequence }))
}

fn ask_parent(
    services: &Services,
    context: &RequestContext,
    args: AskArgs,
) -> Result<serde_json::Value, ServiceError> {
    let scope = services
        .store
        .worker_scope(&context.principal.user_id, &args.worker_id)
        .map_err(store_error)?
        .ok_or_else(worker_unavailable)?;
    if scope.generation != args.generation {
        return Err(ServiceError::new(
            "stale_generation",
            "That question is for an older attempt and was ignored.",
            false,
        ));
    }
    let key = exec_domain::store::orchestration::mailbox_key(
        "ask",
        &args.worker_id,
        args.generation,
        &args.question,
    );
    let sequence = services
        .store
        .mailbox_append(
            &args.worker_id,
            args.generation,
            "question",
            &args.question,
            &key,
            services.now_ms(),
        )
        .map_err(store_error)?;
    notify_changed_with_sink(services.events.as_ref(), &scope.thread_id);
    to_json(&serde_json::json!({ "sequence": sequence }))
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
struct SendMessageArgs {
    worker_id: String,
    text: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct ReportArgs {
    worker_id: String,
    generation: i64,
    summary: String,
    #[allow(dead_code)]
    artifact: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct AskArgs {
    worker_id: String,
    generation: i64,
    question: String,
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
    use super::{attributed_parent_message, is_decision_author, is_plan_decision};

    #[test]
    fn a_parent_message_is_attributed_to_the_parent_not_the_person() {
        let delivered = attributed_parent_message("  status?  ");

        assert_eq!(delivered, "[from parent chat]\n\nstatus?");
    }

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
