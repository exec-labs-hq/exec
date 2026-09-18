use std::collections::HashMap;

use exec_domain::orchestration::eligibility::{
    queue_claim_due, queue_expire_due, resolve_for_role, select_candidate,
};
use exec_domain::orchestration::routes::role_mutation;
use exec_domain::orchestration::types::StartedWorker;
use exec_domain::reliability::ServiceError;
use exec_domain::store::orchestration::{AdmissionLimits, MutationCapability, QueuedRequest};

use super::super::support::{active_org, limits_from, resolve_role};
use super::super::workers::{start_terminal_worker, start_worker, StartWorkerArgs};
use super::DelegatedStartArgs;
use crate::dispatch::RequestContext;
use crate::services::Services;

pub(super) fn is_capacity_refusal(error: &ServiceError) -> bool {
    matches!(
        error.code.as_str(),
        "worker_limit_reached" | "mutation_worker_limit_reached" | "write_lease_held"
    )
}

/// One drain pass over waiting requests, oldest first.
///
/// Each row re-runs the full gate - role, eligibility, capacity - because
/// Settings, capacity, or the worktree may have changed while it waited. A
/// row that still cannot start stays queued; an overdue row settles with a
/// durable request receipt.
pub(crate) fn pump_queue(services: &Services, context: &RequestContext) {
    let user_id = context.principal.user_id.clone();
    let due = match services.store.queue_due(10) {
        Ok(due) => due,
        Err(_) => return,
    };
    let mine: Vec<_> = due
        .into_iter()
        .filter(|row| row.user_id == user_id)
        .collect();
    if mine.is_empty() {
        return;
    }
    let organization_id = active_org(&context.principal)
        .map(|org| org.to_owned())
        .unwrap_or_else(|_| context.principal.user_id.clone());
    let settings = services
        .runtime
        .block_on(exec_domain::cloud_api::orchestration::get_settings(
            services.cloud.as_ref(),
            &organization_id,
        ))
        .unwrap_or_default();
    let limits = limits_from(settings);
    for request in &mine {
        drain_one(services, context, &organization_id, limits, request);
    }
    let names = role_names(services, &organization_id);
    let expired = services.store.queue_expire_overdue(
        &user_id,
        &|role_id| names.get(role_id).cloned(),
        services.now_ms(),
    );
    if matches!(expired, Ok(ref worker_ids) if !worker_ids.is_empty()) {
        for request in &mine {
            exec_domain::orchestration::events::notify_changed_with_sink(
                services.events.as_ref(),
                &request.thread_id,
            );
        }
    }
}

fn drain_one(
    services: &Services,
    context: &RequestContext,
    organization_id: &str,
    limits: AdmissionLimits,
    request: &QueuedRequest,
) {
    let role = match resolve_role(services, organization_id, &request.role_id) {
        Ok(Some(role)) => role,
        _ => {
            let names = role_names(services, organization_id);
            let _ = services.store.expire_queued_row(
                &request.queue_id,
                "invalid_role",
                &|role_id| names.get(role_id).cloned(),
                services.now_ms(),
            );
            return;
        }
    };
    let eligibility = match resolve_for_role(
        &services.store,
        &services.terminal_agents,
        &request.user_id,
        &role,
    ) {
        Ok(eligibility) => eligibility,
        Err(_) => return,
    };
    let selected = match select_candidate(&eligibility, request.requested_agent_id.as_deref()) {
        Ok(selected) => selected,
        Err(_) => return,
    };
    let capacity = services
        .store
        .queue_capacity_ok(
            &request.user_id,
            role_mutation(&role) == MutationCapability::Mutating,
            limits,
        )
        .unwrap_or(false);
    if !queue_claim_due(true, capacity) {
        if queue_expire_due(true, capacity, request.deadline_ms <= services.now_ms()) {
            let names = role_names(services, organization_id);
            let _ = services.store.queue_expire_overdue(
                &request.user_id,
                &|role_id| names.get(role_id).cloned(),
                services.now_ms(),
            );
        }
        return;
    }
    let args = DelegatedStartArgs {
        parent_conversation_id: request.parent_conversation_id.clone(),
        thread_id: request.thread_id.clone(),
        role_id: request.role_id.clone(),
        task: request.task.clone(),
        title: Some(request.title.clone()),
        requested_agent_id: request.requested_agent_id.clone(),
        idempotency_key: request.idempotency_key.clone(),
    };
    let queue_id = request.queue_id.clone();
    let receipt_id = services
        .store
        .delegation_receipt_for_queue(&request.queue_id)
        .ok()
        .flatten();
    match start_delegated_worker_inner(services, context, args, selected, receipt_id) {
        Ok(_) => {
            let _ = services.store.queue_remove(&queue_id);
            exec_domain::orchestration::events::notify_changed_with_sink(
                services.events.as_ref(),
                &request.thread_id,
            );
        }
        Err(error) if is_capacity_refusal(&error) => {}
        Err(error) => {
            let _ = services.store.settle_delegation_receipt_for_queue(
                &queue_id,
                &error.code,
                &error.message,
                services.now_ms(),
            );
            let _ = services.store.queue_remove(&queue_id);
            exec_domain::orchestration::events::notify_changed_with_sink(
                services.events.as_ref(),
                &request.thread_id,
            );
        }
    }
}

pub(super) fn start_delegated_worker_inner(
    services: &Services,
    context: &RequestContext,
    args: DelegatedStartArgs,
    selected: &exec_domain::orchestration::eligibility::EligibleCandidate,
    delegation_receipt_id: Option<String>,
) -> Result<StartedWorker, ServiceError> {
    let start = StartWorkerArgs {
        parent_conversation_id: args.parent_conversation_id,
        thread_id: args.thread_id,
        role_id: args.role_id,
        task: args.task,
        title: args.title,
        candidate_position: Some(selected.candidate_position),
        delegation_receipt_id,
    };
    if selected.interface_mode == "terminal" {
        start_terminal_worker(services, context, start)
    } else {
        start_worker(services, context, start)
    }
}

fn role_names(services: &Services, organization_id: &str) -> HashMap<String, String> {
    let mut names: HashMap<String, String> = exec_domain::orchestration::builtins::built_in_roles()
        .into_iter()
        .map(|role| (role.id, role.name))
        .collect();
    if let Ok(roles) = services
        .runtime
        .block_on(exec_domain::cloud_api::orchestration::list_roles(
            services.cloud.as_ref(),
            organization_id,
        ))
    {
        for role in roles {
            names.entry(role.id).or_insert(role.name);
        }
    }
    names
}
