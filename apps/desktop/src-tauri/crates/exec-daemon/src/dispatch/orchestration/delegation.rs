//! Unified delegated start: one gate, one worker, one route.
//!
//! Every delegated start passes through [`start_delegated_worker`], which
//! resolves the role, enforces the single positive eligibility policy,
//! honors the caller's idempotency key, routes to the selected managed or
//! terminal launcher, and parks capacity-refused requests on the bounded
//! queue instead of failing the parent. The queue drain re-runs this same
//! gate per row, so a start and a retry can never disagree.

use std::collections::HashSet;
use std::sync::{Mutex, OnceLock};

use exec_domain::orchestration::delegation_policy::TASK_MAX_CHARS;
use exec_domain::orchestration::eligibility::{resolve_for_role, select_candidate};
use exec_domain::orchestration::types::WorkerTreePlacement;
use exec_domain::reliability::ServiceError;
use exec_domain::store::orchestration::{AdmissionRefusal, DelegationReceiptRequest, QueueEnqueue};
use serde::Deserialize;

use super::support::{resolve_delegation_role, store_error};
use crate::dispatch::RequestContext;
use crate::services::Services;

#[path = "delegation/receipts.rs"]
mod receipts;
use receipts::{duplicate_response, queued_response, recorded_response, refuse_recorded_request};
#[path = "delegation/queue.rs"]
mod queue;
pub(crate) use queue::pump_queue;
use queue::{is_capacity_refusal, start_delegated_worker_inner};

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub(super) struct DelegatedStartArgs {
    parent_conversation_id: String,
    thread_id: String,
    role_id: String,
    task: String,
    title: Option<String>,
    requested_agent_id: Option<String>,
    idempotency_key: Option<String>,
    /// The plan task this worker executes, when the start came from a plan.
    /// Absent for an unplanned, conversational delegation.
    exec_task_id: Option<String>,
    #[serde(skip)]
    tree_placement: Option<WorkerTreePlacement>,
}

fn in_flight_keys() -> &'static Mutex<HashSet<String>> {
    static KEYS: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    KEYS.get_or_init(|| Mutex::new(HashSet::new()))
}

struct InFlightGuard {
    key: Option<String>,
}

impl InFlightGuard {
    fn claim(key: Option<&str>) -> Self {
        let key = key
            .map(str::trim)
            .filter(|key| !key.is_empty())
            .map(str::to_owned);
        if let Some(key) = &key {
            if let Ok(mut keys) = in_flight_keys().lock() {
                keys.insert(key.clone());
            }
        }
        Self { key }
    }
}

impl Drop for InFlightGuard {
    fn drop(&mut self) {
        if let Some(key) = &self.key {
            if let Ok(mut keys) = in_flight_keys().lock() {
                keys.remove(key);
            }
        }
    }
}

fn duplicate_in_flight(key: &str) -> bool {
    in_flight_keys().lock().is_ok_and(|keys| keys.contains(key))
}

/// The unified start. See the module note for the order of operations.
pub(super) fn start_delegated_worker(
    services: &Services,
    context: &RequestContext,
    args: DelegatedStartArgs,
) -> Result<serde_json::Value, ServiceError> {
    if args.task.chars().count() > TASK_MAX_CHARS {
        return Err(ServiceError::new(
            "task_too_large",
            "That task is too long to delegate. Shorten it and try again.",
            false,
        ));
    }
    pump_queue(services, context);
    let key = args
        .idempotency_key
        .as_deref()
        .map(str::trim)
        .filter(|key| !key.is_empty())
        .map(str::to_owned);
    if let Some(key) = &key {
        if duplicate_in_flight(key) {
            if let Some(worker_id) = services
                .store
                .idempotency_lookup(key)
                .map_err(store_error)?
            {
                return duplicate_response(services, context, &worker_id);
            }
            return Err(ServiceError::new(
                "duplicate_request",
                "That start is already running. Retry with the same key.",
                true,
            ));
        }
        if let Some(worker_id) = services
            .store
            .idempotency_lookup(key)
            .map_err(store_error)?
        {
            return duplicate_response(services, context, &worker_id);
        }
        if let Ok(due) = services.store.queue_due(100) {
            if let Some(waiting) = due.iter().find(|row| {
                row.user_id == context.principal.user_id
                    && row.idempotency_key.as_deref() == Some(key.as_str())
            }) {
                return queued_response(&waiting.queue_id, None);
            }
        }
    }
    let _guard = InFlightGuard::claim(key.as_deref());

    if services
        .store
        .task_thread_requires_repository(
            &context.principal.user_id,
            &args.thread_id,
            &args.parent_conversation_id,
        )
        .map_err(store_error)?
    {
        return Err(exec_domain::orchestration::support::refusal_error(
            AdmissionRefusal::GoalRequiresRepository,
        ));
    }

    let organization_id = context.principal.organization_id.as_deref();
    let created = services
        .store
        .create_delegation_receipt(&DelegationReceiptRequest {
            user_id: &context.principal.user_id,
            thread_id: &args.thread_id,
            parent_conversation_id: &args.parent_conversation_id,
            role_id: &args.role_id,
            task: &args.task,
            idempotency_key: key.as_deref(),
            now_ms: services.now_ms(),
        })
        .map_err(store_error)?;
    if !created.created {
        return recorded_response(services, context, &created.receipt);
    }
    let receipt = created.receipt;
    let tracking_key = created.tracking_key;
    let role = match resolve_delegation_role(services, organization_id, &args.role_id) {
        Ok(Some(role)) => role,
        Ok(None) => {
            let error =
                super::workers::invalid_role_error(services, organization_id, &args.role_id);
            return Err(refuse_recorded_request(
                services,
                &args.thread_id,
                &receipt,
                error,
            ));
        }
        Err(error) => {
            return Err(refuse_recorded_request(
                services,
                &args.thread_id,
                &receipt,
                error,
            ));
        }
    };
    let eligibility = match resolve_for_role(
        &services.store,
        &services.terminal_agents,
        &context.principal.user_id,
        &role,
    ) {
        Ok(eligibility) => eligibility,
        Err(error) => {
            return Err(refuse_recorded_request(
                services,
                &args.thread_id,
                &receipt,
                store_error(error),
            ));
        }
    };
    let selected = match select_candidate(&eligibility, args.requested_agent_id.as_deref()) {
        Ok(selected) => selected,
        Err(refusal) => {
            let error = ServiceError::new(refusal.code, &refusal.message, false);
            return Err(refuse_recorded_request(
                services,
                &args.thread_id,
                &receipt,
                error,
            ));
        }
    };
    let title = args.title.clone().filter(|title| !title.trim().is_empty());
    let tree_placement =
        super::workers::tree_placement(services, context, role.planner_capability)?;
    let queue_placement = tree_placement.clone();
    let launch = DelegatedStartArgs {
        parent_conversation_id: args.parent_conversation_id.clone(),
        thread_id: args.thread_id.clone(),
        role_id: args.role_id.clone(),
        task: args.task.clone(),
        title,
        requested_agent_id: args.requested_agent_id.clone(),
        idempotency_key: key.clone(),
        exec_task_id: args.exec_task_id.clone(),
        tree_placement,
    };

    match start_delegated_worker_inner(
        services,
        context,
        launch,
        selected,
        Some(receipt.id.clone()),
        tracking_key.clone(),
    ) {
        Ok(started) => {
            let value = super::super::support::to_json(&started)?;
            if let Some(key) = &key {
                match services
                    .store
                    .idempotency_claim(key, &started.worker_id, services.now_ms())
                    .map_err(store_error)?
                {
                    // A concurrent duplicate won the race: stop the loser so
                    // two workers never do the same task, and return the one
                    // durable identity.
                    Some(winner) if winner != started.worker_id => {
                        let _ = services
                            .runtime
                            .block_on(exec_domain::orchestration::stop_worker(
                                services.events.as_ref(),
                                services.harness.clone(),
                                services.store.clone(),
                                services.ptys.clone(),
                                context.principal.user_id.clone(),
                                started.worker_id.clone(),
                            ));
                        return duplicate_response(services, context, &winner);
                    }
                    _ => {}
                }
            }
            Ok(value)
        }
        Err(error) if is_capacity_refusal(&error) => {
            let queued_title = args.title.unwrap_or_default();
            let queue_id = services
                .store
                .queue_enqueue(&QueueEnqueue {
                    user_id: &context.principal.user_id,
                    thread_id: &args.thread_id,
                    parent_conversation_id: &args.parent_conversation_id,
                    role_id: &args.role_id,
                    task: &args.task,
                    title: &queued_title,
                    requested_agent_id: args.requested_agent_id.as_deref(),
                    idempotency_key: key.as_deref(),
                    exec_task_id: args.exec_task_id.as_deref(),
                    delegation_receipt_id: Some(&receipt.id),
                    parent_worker_id: queue_placement
                        .as_ref()
                        .map(|placement| placement.parent_worker_id.as_str()),
                    tree_role: queue_placement.as_ref().map(|placement| placement.role),
                    now_ms: services.now_ms(),
                })
                .map_err(store_error)?;
            exec_domain::orchestration::events::notify_changed_with_sink(
                services.events.as_ref(),
                &args.thread_id,
            );
            queued_response(&queue_id, tracking_key.as_deref())
        }
        Err(error) => Err(refuse_recorded_request(
            services,
            &args.thread_id,
            &receipt,
            error,
        )),
    }
}
