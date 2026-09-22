//! Durable orchestration snapshots and local harness labels.

use exec_domain::reliability::ServiceError;
use serde::{Deserialize, Serialize};

use super::support::store_error;
use crate::dispatch::RequestContext;
use crate::services::Services;

#[path = "reads/delta.rs"]
mod delta;
#[path = "reads/status.rs"]
mod status;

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
        "orchestration_delegation_catalog" => {
            delegation_catalog(services, context, decode(payload)?)
        }
        "run_delegation_status" => delegation_status(services, context, decode(payload)?),
        "run_list_workers" => delta::list_workers(services, context, decode(payload)?),
        other => Err(super::super::support::unsupported(other)),
    }
}

fn get_thread(
    services: &Services,
    context: &RequestContext,
    args: ThreadArgs,
) -> Result<serde_json::Value, ServiceError> {
    super::delegation::pump_queue(services, context);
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

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct CatalogArgs {
    role_id: Option<String>,
    /// Optional. Roles are user-scoped, but capacity is per run, so naming a
    /// thread upgrades the answer from "who could take this" to "who could
    /// take this, and is there room right now".
    thread_id: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct DelegationStatusArgs {
    worker_id: Option<String>,
    thread_id: Option<String>,
    #[serde(default)]
    acknowledged_entry_ids: Vec<String>,
}

/// Catalog lists canonical roles with per-candidate eligibility.
///
/// Every candidate carries its interface mode, whether it is enabled and
/// ready, and the precise reason when it is not. The daemon resolves this
/// from live Settings and readiness; the caller never reconstructs it.
fn delegation_catalog(
    services: &Services,
    context: &RequestContext,
    args: CatalogArgs,
) -> Result<serde_json::Value, ServiceError> {
    use super::support::{effective_builtin_roles, resolve_delegation_role};
    use exec_domain::orchestration::eligibility::resolve_for_role;
    let organization_id = context.principal.organization_id.as_deref();
    let mut roles = Vec::new();
    if let Some(role_id) = args.role_id {
        let role =
            resolve_delegation_role(services, organization_id, &role_id)?.ok_or_else(|| {
                ServiceError::new(
                    "invalid_role",
                    "Choose one of the available worker roles.",
                    false,
                )
            })?;
        roles.push(role);
    } else {
        roles.extend(effective_builtin_roles(services, organization_id));
        if let Some(organization_id) = organization_id {
            if let Ok(cloud_roles) =
                services
                    .runtime
                    .block_on(exec_domain::cloud_api::orchestration::list_roles(
                        services.cloud.as_ref(),
                        organization_id,
                    ))
            {
                for role in cloud_roles {
                    if !roles.iter().any(|known| known.id == role.id) {
                        roles.push(role);
                    }
                }
            }
        }
    }
    roles.sort_by(|left, right| left.id.cmp(&right.id));
    let mut rendered = Vec::new();
    let mut canonical_role_ids = Vec::new();
    for role in &roles {
        canonical_role_ids.push(role.id.clone());
        let eligibility = resolve_for_role(
            &services.store,
            &services.terminal_agents,
            &context.principal.user_id,
            role,
        )
        .map_err(store_error)?;
        let mut candidates = Vec::new();
        for candidate in &eligibility.eligible {
            candidates.push(serde_json::json!({
                "agent_id": candidate.agent_id,
                "interface_mode": candidate.interface_mode,
                "enabled": true,
                "ready": true,
                "candidate_position": candidate.candidate_position,
            }));
        }
        for candidate in &eligibility.ineligible {
            candidates.push(serde_json::json!({
                "agent_id": candidate.agent_id,
                "interface_mode": candidate.interface_mode,
                "enabled": candidate.reason != "agent_disabled",
                "ready": false,
                "reason": candidate.reason,
                "detail": candidate.detail,
                "candidate_position": 0,
            }));
        }
        rendered.push(serde_json::json!({
            "role_id": role.id,
            "role_name": role.name,
            "candidates": candidates,
        }));
    }
    to_json(&serde_json::json!({
        "roles": rendered,
        "canonical_role_ids": canonical_role_ids,
        "capacity": delta::capacity_for(services, context, args.thread_id.as_deref()),
    }))
}

fn delegation_status(
    services: &Services,
    context: &RequestContext,
    args: DelegationStatusArgs,
) -> Result<serde_json::Value, ServiceError> {
    if let Some(worker_id) = args.worker_id {
        let scope = services
            .store
            .worker_scope(&context.principal.user_id, &worker_id)
            .map_err(store_error)?
            .ok_or_else(|| {
                ServiceError::new("worker_unavailable", "That worker is unavailable.", false)
            })?;
        for entry_id in &args.acknowledged_entry_ids {
            services
                .store
                .mailbox_acknowledge_entry(
                    &worker_id,
                    scope.generation,
                    entry_id,
                    services.now_ms(),
                )
                .map_err(store_error)?;
        }
        // Reading worker status replays unacknowledged mail by stable identity.
        // A SQLite transaction and a process response cannot commit together,
        // so at-least-once replay is the durable guarantee at this boundary.
        let mailbox = services
            .store
            .mailbox_drain_for_worker(&worker_id, scope.generation, services.now_ms())
            .map_err(store_error)?
            .into_iter()
            .map(|entry| {
                serde_json::json!({
                    "entry_id": entry.entry_id,
                    "sequence": entry.sequence,
                    "kind": entry.kind,
                    "payload": entry.payload_text,
                })
            })
            .collect::<Vec<_>>();
        // The mailbox is an at-least-once notice stream with a smaller payload
        // limit than a report. Return the durable current report separately so
        // a notice cannot truncate or replace the parent's actual result.
        let delivery = services
            .store
            .worker_delivery_status(&worker_id, scope.generation)
            .map_err(store_error)?;
        let active_question = services
            .store
            .active_worker_question(&worker_id, scope.generation)
            .map_err(store_error)?;
        return to_json(&serde_json::json!({
            "worker_id": worker_id,
            "state": scope.attempt_state,
            "generation": scope.generation,
            "result_source": delivery.result_source,
            "current_report": {
                "report_id": delivery.current_report_id,
                "revision": delivery.current_report_revision,
                "kind": delivery.current_report_kind,
                "summary": delivery.current_report_summary,
            },
            "active_question": active_question.map(status::active_question),
            "mailbox": mailbox,
        }));
    }
    let thread_id = args.thread_id.ok_or_else(|| {
        ServiceError::new("invalid_request", "Provide a worker or thread.", false)
    })?;
    super::delegation::pump_queue(services, context);
    to_json(
        &services
            .store
            .thread_orchestration(&context.principal.user_id, &thread_id, services.now_ms())
            .map_err(store_error)?,
    )
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ThreadAgents {
    thread_id: String,
    harness_ids: Vec<String>,
}
