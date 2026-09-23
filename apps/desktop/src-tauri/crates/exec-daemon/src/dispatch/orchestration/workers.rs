//! Admission of managed, terminal, and one-off workers.

use exec_domain::cloud_api::orchestration::{self as cloud, Role};
use exec_domain::orchestration::types::{StartedWorker, WorkerStartRequest, WorkerTreePlacement};
use exec_domain::reliability::ServiceError;
use exec_domain::store::orchestration::{AdmissionLimits, WorkerRole};
use exec_domain::SubscriberId;
use serde::{Deserialize, Serialize};

use super::support::{
    active_org, default_worker_title, delegation_settings, limits_from, resolve_delegation_role,
    skill_body_for, terminal_context,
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
        "orchestration_start_worker" => {
            to_json(&start_worker(services, context, decode(payload)?)?)
        }
        "orchestration_start_delegated_worker" => {
            super::delegation::start_delegated_worker(services, context, decode(payload)?)
        }
        "orchestration_start_terminal_worker" => {
            to_json(&start_terminal_worker(services, context, decode(payload)?)?)
        }
        "orchestration_start_ephemeral_worker" => to_json(&start_ephemeral_worker(
            services,
            context,
            decode(payload)?,
        )?),
        other => Err(super::super::support::unsupported(other)),
    }
}

pub(super) fn start_worker(
    services: &Services,
    context: &RequestContext,
    args: StartWorkerArgs,
) -> Result<StartedWorker, ServiceError> {
    let configured = configured_worker(services, context, &args.role_id, &args.task, args.title)?;
    let tree_placement = match args.tree_placement {
        Some(placement) => Some(placement),
        None => tree_placement(services, context, configured.role.planner_capability)?,
    };
    services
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
            configured.role,
            configured.limits,
            configured.skill_body,
            WorkerStartRequest {
                user_id: context.principal.user_id.clone(),
                thread_id: args.thread_id,
                parent_conversation_id: args.parent_conversation_id,
                task: args.task,
                title: configured.title,
                exec_task_id: args.exec_task_id,
                from_position: args.candidate_position.unwrap_or(0),
                delegation_receipt_id: args.delegation_receipt_id,
                tree_placement,
            },
        ))
}

pub(super) fn start_terminal_worker(
    services: &Services,
    context: &RequestContext,
    args: StartWorkerArgs,
) -> Result<StartedWorker, ServiceError> {
    let configured = configured_worker(services, context, &args.role_id, &args.task, args.title)?;
    let tree_placement = match args.tree_placement {
        Some(placement) => Some(placement),
        None => tree_placement(services, context, configured.role.planner_capability)?,
    };
    if tree_placement
        .as_ref()
        .is_some_and(|placement| placement.role == WorkerRole::Orchestrator)
    {
        // A recursive parent needs a managed conversation for its direct
        // children to wake. A terminal process has no such conversation, so
        // admitting it as an orchestrator would create a mailbox no parent
        // turn can ever receive.
        return Err(ServiceError::new(
            "orchestrator_requires_managed",
            "An orchestration role requires a managed coding agent.",
            false,
        ));
    }
    let owner = SubscriberId::from_authorized_host_id("*".to_string());
    services
        .runtime
        .block_on(exec_domain::orchestration::start_terminal_worker(
            terminal_context(services, context.principal.clone()),
            services.store.clone(),
            services.ptys.clone(),
            services.terminal_agents.clone(),
            configured.role,
            configured.limits,
            configured.skill_body,
            owner,
            Some(
                services
                    .delegations
                    .issuer(context.principal.clone(), context.delegated_actor.clone()),
            ),
            WorkerStartRequest {
                user_id: context.principal.user_id.clone(),
                thread_id: args.thread_id,
                parent_conversation_id: args.parent_conversation_id,
                task: args.task,
                title: configured.title,
                exec_task_id: args.exec_task_id,
                from_position: args.candidate_position.unwrap_or(0),
                delegation_receipt_id: args.delegation_receipt_id,
                tree_placement,
            },
        ))
}

fn start_ephemeral_worker(
    services: &Services,
    context: &RequestContext,
    args: StartEphemeralArgs,
) -> Result<StartedWorker, ServiceError> {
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
            model_effort: args.model_effort,
        }],
    };
    services
        .runtime
        .block_on(exec_domain::orchestration::start_worker(
            services.events.as_ref(),
            services.harness.clone(),
            services.store.clone(),
            services.tasks.clone(),
            Some(services.delegations.issuer(context.principal.clone(), None)),
            role,
            limits_from(settings),
            None,
            WorkerStartRequest {
                user_id: context.principal.user_id.clone(),
                thread_id: args.thread_id,
                parent_conversation_id: args.parent_conversation_id,
                task: args.task,
                title,
                // An ad-hoc worker is started outside any plan by definition.
                exec_task_id: None,
                from_position: 0,
                delegation_receipt_id: None,
                tree_placement: None,
            },
        ))
}

/// Converts an authenticated delegated actor into the durable direct-parent
/// fact that admission verifies in its own transaction. Normal desktop starts
/// remain outside the tree and retain their existing `None` placement.
pub(super) fn tree_placement(
    services: &Services,
    context: &RequestContext,
    child_is_orchestrator: bool,
) -> Result<Option<WorkerTreePlacement>, ServiceError> {
    let Some(actor) = context.delegated_actor.as_ref() else {
        return Ok(None);
    };
    let parent_worker_id = if actor.root {
        let conversation_id = actor
            .conversation_id
            .as_deref()
            .unwrap_or(&actor.parent_conversation_id);
        services
            .store
            .control_run_for_conversation(
                &actor.principal.user_id,
                &actor.thread_id,
                conversation_id,
            )
            .map_err(super::support::store_error)?
            .map(|control| control.worker_id)
            .ok_or_else(|| {
                ServiceError::new(
                    "unauthorized",
                    "This worker is not allowed to do that.",
                    false,
                )
            })?
    } else {
        actor.worker_id.clone()
    };
    Ok(Some(WorkerTreePlacement {
        parent_worker_id,
        role: if child_is_orchestrator {
            WorkerRole::Orchestrator
        } else {
            WorkerRole::Worker
        },
    }))
}

fn configured_worker(
    services: &Services,
    context: &RequestContext,
    role_id: &str,
    task: &str,
    supplied_title: Option<String>,
) -> Result<ConfiguredWorker, ServiceError> {
    let organization_id = context.principal.organization_id.as_deref();
    let role = resolve_delegation_role(services, organization_id, role_id)?
        .ok_or_else(|| invalid_role_error(services, organization_id, role_id))?;
    let settings = delegation_settings(services, organization_id);
    let skill_body = match organization_id {
        Some(organization_id) => {
            skill_body_for(services, organization_id, role.skill_id.as_deref())?
        }
        None => None,
    };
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

pub(super) fn invalid_role_error(
    services: &Services,
    organization_id: Option<&str>,
    role_id: &str,
) -> ServiceError {
    let mut valid: Vec<String> = exec_domain::orchestration::builtins::built_in_roles()
        .into_iter()
        .flat_map(|role| [role.id, role.slug])
        .collect();
    if let Some(organization_id) = organization_id {
        if let Ok(settings_roles) = services
            .runtime
            .block_on(cloud::list_roles(services.cloud.as_ref(), organization_id))
        {
            for role in settings_roles {
                if !valid.contains(&role.id) {
                    valid.push(role.id.clone());
                }
                if !valid.contains(&role.slug) {
                    valid.push(role.slug);
                }
            }
        }
    }
    valid.sort();
    ServiceError::new(
        "invalid_role",
        format!(
            "Unknown role '{}'. Choose one of the available worker roles: {}.",
            role_id,
            valid.join(", ")
        ),
        false,
    )
}

fn ephemeral_name(name: &str) -> String {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        "Worker".to_owned()
    } else {
        trimmed.chars().take(60).collect()
    }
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
pub(super) struct StartWorkerArgs {
    pub(super) parent_conversation_id: String,
    pub(super) thread_id: String,
    pub(super) role_id: String,
    pub(super) task: String,
    pub(super) title: Option<String>,
    pub(super) candidate_position: Option<i64>,
    /// The plan task this worker executes. Absent for an unplanned start.
    #[serde(default)]
    pub(super) exec_task_id: Option<String>,
    #[serde(skip)]
    pub(super) delegation_receipt_id: Option<String>,
    /// Durable placement only supplied by the verified delegation pipeline.
    #[serde(skip)]
    pub(super) tree_placement: Option<WorkerTreePlacement>,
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
    #[serde(default)]
    model_effort: Option<String>,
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

    #[test]
    fn deserializes_ephemeral_worker_with_model_effort() {
        let json = serde_json::json!({
            "parent_conversation_id": "c1",
            "thread_id": "t1",
            "name": "Tester",
            "instructions": "inst",
            "harness_id": "claude_code",
            "model_id": "claude-3-7-sonnet",
            "model_effort": "low",
            "task": "do work",
        });
        let args: super::StartEphemeralArgs = serde_json::from_value(json).unwrap();
        assert_eq!(args.model_effort.as_deref(), Some("low"));

        let legacy_json = serde_json::json!({
            "parent_conversation_id": "c1",
            "thread_id": "t1",
            "name": "Tester",
            "instructions": "inst",
            "harness_id": "claude_code",
            "model_id": "claude-3-7-sonnet",
            "task": "do work",
        });
        let legacy_args: super::StartEphemeralArgs = serde_json::from_value(legacy_json).unwrap();
        assert_eq!(legacy_args.model_effort, None);
    }
}
