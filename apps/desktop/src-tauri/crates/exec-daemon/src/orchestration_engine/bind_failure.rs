//! Safe, idempotent history for a worker that failed before its first prompt.

use exec_domain::orchestration::service::OrchestrationService;
use exec_domain::store::ledger::{AppendItem, ContentOrigin, ItemKind, ItemSource};
use exec_domain::store::orchestration::InitialPromptFailure;

use super::super::executor_select::ExecutorError;
use super::super::launch::AdmittingAttempt;

pub(super) fn record(
    service: &OrchestrationService,
    attempt: &AdmittingAttempt,
    conversation_id: &str,
    error: &ExecutorError,
    now_ms: i64,
) -> Result<bool, String> {
    // Executor errors can include arbitrary provider text. Only code-selected
    // copy enters history; never persist raw errors or process environments.
    let message = match error.code {
        "agent_not_ready" => "This agent is unavailable. Check its settings, then Retry.",
        "unsupported_capability" => {
            "This agent could not load the required tools. Retry it or choose another agent."
        }
        "prompt_too_large" => "This agent's task is too long. Shorten it, then Retry.",
        _ => "This agent could not start. Retry it or check its account in Settings.",
    };
    let payload = serde_json::json!({
        "failure": { "code": error.code, "message": message, "retryable": error.pre_start },
        "orchestration": {
            "workerId": attempt.worker_id, "generation": attempt.generation,
            "harnessId": attempt.harness_id, "stage": "initial_prompt",
        },
    })
    .to_string();
    let identity = format!(
        "swarm-start-failed:{}:{}",
        attempt.worker_id, attempt.generation
    );
    service
        .fail_initial_worker_prompt(InitialPromptFailure {
            worker_id: &attempt.worker_id,
            generation: attempt.generation,
            run_id: &attempt.run_id,
            failure_code: error.code,
            now_ms,
            item: AppendItem {
                id: &uuid::Uuid::new_v4().to_string(),
                conversation_id,
                user_id: &attempt.user_id,
                source: ItemSource::Host,
                kind: ItemKind::Error,
                native_event_id: Some(&identity),
                turn_id: None,
                parent_item_id: None,
                content_origin: ContentOrigin::SystemGenerated,
                rights_basis: "exec_generated",
                text_content: Some(message),
                payload_json: Some(&payload),
                now: (now_ms / 1000).max(1),
            },
        })
        .map(|done| done.ended)
        .map_err(|e| e.code.to_string())
}

/// Preserve the running attempt while scoped teardown still needs confirmation.
pub(super) fn settle_sandbox_launch(
    store: &exec_domain::store::Store,
    attempt: &AdmittingAttempt,
    now_ms: i64,
) -> Result<(), String> {
    use super::super::settle;
    use exec_domain::orchestration::message::Outcome;
    if let Some((run, path, parent, parent_path, _, _)) =
        settle::active_worker_facts(store, &attempt.worker_id, attempt.generation)?
    {
        settle::insert_fallback_result(
            store,
            &run,
            &attempt.worker_id,
            attempt.generation,
            &path,
            &parent,
            &parent_path,
            Outcome::Failed,
            "The sandbox worker could not start.",
            now_ms,
        )?;
        settle::mark_worker_settling(store, &attempt.worker_id, now_ms)?;
    }
    Ok(())
}
