use exec_domain::orchestration::types::StartedWorker;
use exec_domain::reliability::ServiceError;
use exec_domain::store::orchestration::{DelegationReceiptState, DelegationReceiptView};

use super::super::super::support::to_json;
use super::super::support::store_error;
use crate::dispatch::RequestContext;
use crate::services::Services;

pub(super) fn queued_response(
    queue_id: &str,
    tracking_key: Option<&str>,
) -> Result<serde_json::Value, ServiceError> {
    let mut response = serde_json::json!({
        "status": "queued",
        "queue_id": queue_id,
        "detail": "Queued until a worker slot is available.",
    });
    if let Some(key) = tracking_key {
        response["trackingKey"] = serde_json::Value::String(key.to_owned());
    }
    to_json(&response)
}

/// Rebuild the earlier response from durable state for an idempotent replay.
pub(super) fn duplicate_response(
    services: &Services,
    context: &RequestContext,
    worker_id: &str,
) -> Result<serde_json::Value, ServiceError> {
    let scope = services
        .store
        .worker_scope(&context.principal.user_id, worker_id)
        .map_err(store_error)?
        .ok_or_else(|| {
            ServiceError::new("worker_unavailable", "That worker is unavailable.", false)
        })?;
    let started = StartedWorker {
        worker_id: worker_id.to_string(),
        run_id: scope.run_id.clone(),
        thread_id: scope.thread_id.clone(),
        conversation_id: scope.conversation_id.clone(),
        pty_id: scope.terminal_slot_id.clone(),
        harness_id: String::new(),
        model_id: None,
        model_effort: None,
        title: scope.task.clone(),
        role_name: scope.role_id.clone(),
        tracking_key: None,
    };
    let mut value = to_json(&started)?;
    value["duplicate"] = serde_json::Value::Bool(true);
    Ok(value)
}

pub(super) fn recorded_response(
    services: &Services,
    context: &RequestContext,
    receipt: &DelegationReceiptView,
) -> Result<serde_json::Value, ServiceError> {
    if let Some(error) = settled_failure_without_worker(receipt) {
        return Err(error);
    }
    match receipt.state {
        DelegationReceiptState::Queued => {
            queued_response(receipt.queue_id.as_deref().unwrap_or_default(), None)
        }
        DelegationReceiptState::Started | DelegationReceiptState::Settled => {
            receipt.worker_id.as_deref().map_or_else(
                || {
                    Err(ServiceError::new(
                        "delegation_record_incomplete",
                        "Exec is still recording that delegation. Retry with the same key.",
                        true,
                    ))
                },
                |worker_id| duplicate_response(services, context, worker_id),
            )
        }
        DelegationReceiptState::Refused => Err(ServiceError::new(
            receipt
                .failure_code
                .as_deref()
                .unwrap_or("delegation_refused"),
            receipt
                .failure_message
                .as_deref()
                .unwrap_or("That delegation could not be started."),
            false,
        )),
        DelegationReceiptState::Pending => Err(ServiceError::new(
            "duplicate_request",
            "That start is already running. Retry with the same key.",
            true,
        )),
    }
}

fn settled_failure_without_worker(receipt: &DelegationReceiptView) -> Option<ServiceError> {
    if receipt.state != DelegationReceiptState::Settled || receipt.worker_id.is_some() {
        return None;
    }
    let failure_code = receipt.failure_code.as_deref()?;
    Some(ServiceError::new(
        failure_code,
        receipt
            .failure_message
            .as_deref()
            .unwrap_or("That delegation could not be started."),
        false,
    ))
}

pub(super) fn refuse_recorded_request(
    services: &Services,
    thread_id: &str,
    receipt: &DelegationReceiptView,
    error: ServiceError,
) -> ServiceError {
    match services.store.refuse_delegation_receipt(
        &receipt.id,
        &error.code,
        &error.message,
        services.now_ms(),
    ) {
        Ok(_) => {
            exec_domain::orchestration::events::notify_changed_with_sink(
                services.events.as_ref(),
                thread_id,
            );
            error
        }
        Err(_) => ServiceError::new(
            "delegation_record_failed",
            "Exec could not record the outcome of that delegation. Retry with the same key.",
            true,
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::settled_failure_without_worker;
    use exec_domain::store::orchestration::{DelegationReceiptState, DelegationReceiptView};

    #[test]
    fn a_settled_queue_failure_is_not_reported_as_incomplete() {
        let receipt = DelegationReceiptView {
            id: "receipt-1".to_owned(),
            role_id: "builtin_reviewer".to_owned(),
            state: DelegationReceiptState::Settled,
            worker_id: None,
            queue_id: Some("queue-1".to_owned()),
            failure_code: Some("agent_disabled".to_owned()),
            failure_message: Some("Enable a coding agent in Settings.".to_owned()),
            created_at_ms: 1,
            updated_at_ms: 2,
        };
        let error = settled_failure_without_worker(&receipt).expect("a final failure");
        assert_eq!(error.code, "agent_disabled");
        assert!(!error.retryable);
    }
}
