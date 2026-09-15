//! Admission of managed, terminal, and one-off workers.

use exec_domain::cloud_api::orchestration::{self as cloud, Role};
use exec_domain::reliability::ServiceError;
use exec_domain::store::orchestration::AdmissionLimits;
use exec_domain::SubscriberId;
use serde::{Deserialize, Serialize};

use super::support::{
    active_org, default_worker_title, limits_from, resolve_role, skill_body_for, terminal_context,
};
use crate::dispatch::RequestContext;
use crate::services::Services;

pub(super) fn dispatch(
    services: &Services,
    context: &RequestContext,
    name: &str,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    match name {
        "orchestration_start_worker" => start_worker(services, context, decode(payload)?),
        "orchestration_start_terminal_worker" => {
            start_terminal_worker(services, context, decode(payload)?)
        }
        "orchestration_start_ephemeral_worker" => {
            start_ephemeral_worker(services, context, decode(payload)?)
        }
        other => Err(super::super::support::unsupported(other)),
    }
}

fn start_worker(
    services: &Services,
    context: &RequestContext,
    args: StartWorkerArgs,
) -> Result<serde_json::Value, ServiceError> {
    let configured = configured_worker(services, context, &args.role_id, &args.task, args.title)?;
    to_json(
        &services
            .runtime
            .block_on(exec_domain::orchestration::start_worker(
                services.events.as_ref(),
                services.harness.clone(),
                services.store.clone(),
                services.tasks.clone(),
                Some(
                    services
                        .delegations
                        .issuer(context.principal.clone(), context.delegated_actor.clone()),
                ),
                context.principal.user_id.clone(),
                args.thread_id,
                args.parent_conversation_id,
                configured.role,
                configured.limits,
                configured.skill_body,
                args.task,
                configured.title,
                args.candidate_position.unwrap_or(0),
            ))?,
    )
}

fn start_terminal_worker(
    services: &Services,
    context: &RequestContext,
    args: StartWorkerArgs,
) -> Result<serde_json::Value, ServiceError> {
    let configured = configured_worker(services, context, &args.role_id, &args.task, args.title)?;
    let owner = SubscriberId::from_authorized_host_id(context.subscriber_id.clone());
    to_json(
        &services
            .runtime
            .block_on(exec_domain::orchestration::start_terminal_worker(
                terminal_context(services, context.principal.clone()),
                services.store.clone(),
                services.ptys.clone(),
                services.terminal_agents.clone(),
                context.principal.user_id.clone(),
                args.thread_id,
                args.parent_conversation_id,
                configured.role,
                configured.limits,
                configured.skill_body,
                args.task,
                configured.title,
                args.candidate_position.unwrap_or(0),
                owner,
                Some(
                    services
                        .delegations
                        .issuer(context.principal.clone(), context.delegated_actor.clone()),
                ),
            ))?,
    )
}

fn start_ephemeral_worker(
    services: &Services,
    context: &RequestContext,
    args: StartEphemeralArgs,
) -> Result<serde_json::Value, ServiceError> {
    let organization_id = active_org(&context.principal)?;
    let settings = services.runtime.block_on(cloud::get_settings(
        services.cloud.as_ref(),
        organization_id,
    ))?;
    let name = ephemeral_name(&args.name);
    let title = default_worker_title(&name, &args.task);
    let role = cloud::Role {
        id: format!("adhoc_{}", uuid::Uuid::new_v4()),
        built_in: false,
        slug: "adhoc".to_owned(),
        name: name.clone(),
        summary: String::new(),
        instructions: args.instructions,
        mutation_capability: "read_only".to_owned(),
        planner_capability: false,
        skill_id: None,
        candidates: vec![cloud::RoleCandidate {
            position: 0,
            interface_mode: "managed".to_owned(),
            harness_id: args.harness_id,
            model_id: args.model_id,
        }],
    };
    to_json(
        &services
            .runtime
            .block_on(exec_domain::orchestration::start_worker(
                services.events.as_ref(),
                services.harness.clone(),
                services.store.clone(),
                services.tasks.clone(),
                Some(services.delegations.issuer(context.principal.clone(), None)),
                context.principal.user_id.clone(),
                args.thread_id,
                args.parent_conversation_id,
                role,
                limits_from(settings),
                None,
                args.task,
                title,
                0,
            ))?,
    )
}

fn configured_worker(
    services: &Services,
    context: &RequestContext,
    role_id: &str,
    task: &str,
    supplied_title: Option<String>,
) -> Result<ConfiguredWorker, ServiceError> {
    let organization_id = active_org(&context.principal)?;
    let role = resolve_role(services, organization_id, role_id)?.ok_or_else(role_unavailable)?;
    let settings = services.runtime.block_on(cloud::get_settings(
        services.cloud.as_ref(),
        organization_id,
    ))?;
    let skill_body = skill_body_for(services, organization_id, role.skill_id.as_deref())?;
    let title = supplied_title
        .and_then(|title| {
            let trimmed = title.trim().to_owned();
            (!trimmed.is_empty()).then_some(trimmed)
        })
        .unwrap_or_else(|| default_worker_title(&role.name, task));
    Ok(ConfiguredWorker {
        role,
        limits: limits_from(settings),
        skill_body,
        title,
    })
}

fn ephemeral_name(name: &str) -> String {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        "Worker".to_owned()
    } else {
        trimmed.chars().take(60).collect()
    }
}

fn role_unavailable() -> ServiceError {
    ServiceError::new("role_unavailable", "That role is unavailable.", false)
}

fn decode<T: for<'de> Deserialize<'de>>(payload: serde_json::Value) -> Result<T, ServiceError> {
    super::super::support::decode(payload)
}

fn to_json<T: Serialize>(value: &T) -> Result<serde_json::Value, ServiceError> {
    super::super::support::to_json(value)
}

struct ConfiguredWorker {
    role: Role,
    limits: AdmissionLimits,
    skill_body: Option<String>,
    title: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct StartWorkerArgs {
    parent_conversation_id: String,
    thread_id: String,
    role_id: String,
    task: String,
    title: Option<String>,
    candidate_position: Option<i64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct StartEphemeralArgs {
    parent_conversation_id: String,
    thread_id: String,
    name: String,
    instructions: String,
    harness_id: String,
    model_id: Option<String>,
    task: String,
}

#[cfg(test)]
mod tests {
    use super::ephemeral_name;

    #[test]
    fn normalizes_ephemeral_names_without_expanding_the_contract() {
        assert_eq!(ephemeral_name("  "), "Worker");
        assert_eq!(ephemeral_name("  Investigate  "), "Investigate");
        assert_eq!(ephemeral_name(&"x".repeat(61)), "x".repeat(60));
    }
}
