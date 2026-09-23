//! Worker result, question, and answer delivery.
//!
//! These paths are intentionally separate from the broader lifecycle handler:
//! they own revision identity, question state, and the durable parent-facing
//! result contract.

use exec_domain::harness_host::runtime::send_conversation_text;
use exec_domain::orchestration::events::notify_changed_with_sink;
use exec_domain::reliability::ServiceError;
use exec_domain::store::orchestration::{AnswerClaim, QuestionInput, ReportInput, ReportKind};
use serde::Deserialize;

use super::super::support::store_error;
use super::{to_json, worker_unavailable};
use crate::dispatch::RequestContext;
use crate::services::Services;

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub(super) struct SendMessageArgs {
    worker_id: String,
    text: String,
    #[serde(default)]
    question_id: Option<String>,
    #[serde(default)]
    interrupt: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub(super) struct ReportArgs {
    worker_id: String,
    generation: i64,
    summary: String,
    #[serde(default)]
    request_id: Option<String>,
    #[serde(default)]
    kind: Option<String>,
    artifact: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub(super) struct AskArgs {
    worker_id: String,
    generation: i64,
    question: String,
    #[serde(default)]
    request_id: Option<String>,
}

pub(super) fn send_worker_message(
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
    if let Some(question_id) = args.question_id.as_deref() {
        let claim = services
            .store
            .claim_worker_question_answer(
                &args.worker_id,
                scope.generation,
                question_id,
                &args.text,
                services.now_ms(),
            )
            .map_err(store_error)?;
        if claim == AnswerClaim::AlreadyAnswered {
            return to_json(&serde_json::json!({
                "question_id": question_id,
                "disposition": "replayed",
            }));
        }
        if claim == AnswerClaim::Retry {
            // `session.send` has no idempotency key. After a process crash we
            // cannot distinguish "not sent" from "sent before completion was
            // recorded", so retrying would risk a duplicate user turn.
            return Err(ServiceError::new(
                "answer_outcome_unknown",
                "The answer may have been delivered. Check the worker before sending another answer.",
                false,
            ));
        }
    }
    if args.interrupt && args.question_id.is_none() {
        // Cut the worker's current turn so the redirect lands now instead of
        // after whatever it is looping on. Best effort: an idle worker has no
        // turn to interrupt, and that is not an error - the message below just
        // starts a fresh turn either way.
        if let Err(error) = services.runtime.block_on(
            exec_domain::harness_host::runtime::operations::session_lifecycle::harness_session_interrupt(
                services.harness.clone(),
                user_id.clone(),
                conversation_id.clone(),
            ),
        ) {
            eprintln!(
                "[orchestration] interrupt before redirect failed for {conversation_id}: {error:?}"
            );
        }
    }
    services.runtime.block_on(send_conversation_text(
        services.harness.clone(),
        services.tasks.clone(),
        user_id,
        conversation_id,
        attributed_parent_message(&args.text),
        scope.model_effort,
    ))?;
    if let Some(question_id) = args.question_id.as_deref() {
        if !services
            .store
            .complete_worker_question_answer(question_id, services.now_ms())
            .map_err(store_error)?
        {
            return Err(ServiceError::new(
                "question_timed_out",
                "The worker question timed out before the answer was delivered.",
                false,
            ));
        }
    }
    notify_changed_with_sink(services.events.as_ref(), &scope.thread_id);
    to_json(&serde_json::json!({
        "question_id": args.question_id,
        "disposition": "delivered",
    }))
}

pub(super) fn report_worker(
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
    if services
        .store
        .active_worker_question(&args.worker_id, args.generation)
        .map_err(store_error)?
        .is_some()
    {
        return Err(ServiceError::new(
            "worker_waiting_parent",
            "This worker is waiting for a parent answer.",
            false,
        ));
    }
    let kind = args
        .kind
        .as_deref()
        .map(ReportKind::parse)
        .transpose()
        .map_err(store_error)?
        .unwrap_or(ReportKind::Final);
    let artifacts = args.artifact.into_iter().collect::<Vec<_>>();
    let artifacts_json = serde_json::to_string(&artifacts).map_err(|_| {
        ServiceError::new("invalid_request", "That report artifact is invalid.", false)
    })?;
    let request_id = args.request_id.unwrap_or_else(|| {
        legacy_request_id("report", &args.worker_id, args.generation, &args.summary)
    });
    let report = services
        .store
        .record_worker_report(
            ReportInput {
                worker_id: &args.worker_id,
                generation: args.generation,
                request_id: &request_id,
                summary: &args.summary,
                kind,
                artifacts_json: &artifacts_json,
            },
            services.now_ms(),
        )
        .map_err(store_error)?;
    notify_changed_with_sink(services.events.as_ref(), &scope.thread_id);
    to_json(&report)
}

pub(super) fn ask_parent(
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
    let request_id = args.request_id.unwrap_or_else(|| {
        legacy_request_id("ask", &args.worker_id, args.generation, &args.question)
    });
    let question = services
        .store
        .record_worker_question(
            QuestionInput {
                worker_id: &args.worker_id,
                generation: args.generation,
                request_id: &request_id,
                question: &args.question,
            },
            services.now_ms(),
        )
        .map_err(store_error)?;
    notify_changed_with_sink(services.events.as_ref(), &scope.thread_id);
    to_json(&serde_json::json!({
        "worker_id": args.worker_id,
        "generation": args.generation,
        "question_id": question.question_id,
        "disposition": question.disposition,
        "must_end_turn": true,
        "expires_at_ms": question.expires_at_ms,
    }))
}

fn attributed_parent_message(text: &str) -> String {
    format!("[from parent chat]\n\n{}", text.trim())
}

fn legacy_request_id(prefix: &str, worker_id: &str, generation: i64, text: &str) -> String {
    exec_domain::store::orchestration::mailbox_key(prefix, worker_id, generation, text)
}

#[cfg(test)]
mod tests {
    use super::attributed_parent_message;

    #[test]
    fn attributes_parent_messages() {
        assert_eq!(
            attributed_parent_message("  status?  "),
            "[from parent chat]\n\nstatus?"
        );
    }
}
