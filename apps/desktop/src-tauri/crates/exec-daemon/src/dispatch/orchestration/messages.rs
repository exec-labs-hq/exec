//! The Console's view of a Run's messages and of a workspace's sessions.

use exec_domain::orchestration::events::{notify_changed_with_sink, notify_message_with_sink};
use exec_domain::orchestration::message::MessageKind;
use exec_domain::reliability::ServiceError;
use exec_domain::store::orchestration::{MessagesQuery, PersonSend, CONSOLE_MESSAGES_PAGE};
use serde::Deserialize;

use super::support::store_error;
use crate::dispatch::RequestContext;
use crate::services::Services;

pub(super) fn dispatch(
    services: &Services,
    context: &RequestContext,
    name: &str,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    match name {
        "orchestration_messages_list" => list(services, context, decode(payload)?),
        "orchestration_send" => send(services, context, decode(payload)?),
        "orchestration_thread_sessions" => sessions(services, context, decode(payload)?),
        "orchestration_thread_session_seen" => seen(services, context, decode(payload)?),
        other => Err(super::super::support::unsupported(other)),
    }
}

fn list(
    services: &Services,
    context: &RequestContext,
    args: ListArgs,
) -> Result<serde_json::Value, ServiceError> {
    let page = services
        .store
        .orchestration_messages_list(
            &context.principal.user_id,
            &MessagesQuery {
                run_id: &args.run_id,
                worker_id: args.worker_id.as_deref(),
                questions_only: args.questions_only,
                after_seq: args.after_seq.unwrap_or(0).max(0),
                limit: args.limit.unwrap_or(CONSOLE_MESSAGES_PAGE),
            },
        )
        .map_err(store_error)?;
    to_json(&page)
}

fn send(
    services: &Services,
    context: &RequestContext,
    args: SendArgs,
) -> Result<serde_json::Value, ServiceError> {
    let kind = MessageKind::parse(&args.kind).ok_or_else(|| {
        ServiceError::new("invalid_request", "That message kind is not valid.", false)
    })?;
    let user_id = &context.principal.user_id;
    let delivered = services
        .swarm
        .person_send(
            user_id,
            &PersonSend {
                run_id: args.run_id.clone(),
                to: args.to,
                kind,
                text: args.text,
                re: args.re_message_id,
                interrupt: args.interrupt,
                key: args.idempotency_key,
            },
            services.now_ms(),
        )
        .map_err(refused)?;
    if !delivered.replayed {
        if let Some(thread_id) = services
            .store
            .orchestration_run_thread(user_id, &args.run_id)
            .map_err(store_error)?
        {
            notify_message_with_sink(services.events.as_ref(), &thread_id, &args.run_id);
            notify_changed_with_sink(services.events.as_ref(), &thread_id);
        }
    }
    Ok(serde_json::json!({
        "messageId": delivered.message.message_id,
        "runSeq": delivered.message.run_seq,
        "replayed": delivered.replayed,
    }))
}

fn sessions(
    services: &Services,
    context: &RequestContext,
    args: SessionsArgs,
) -> Result<serde_json::Value, ServiceError> {
    let user = &context.principal.user_id;
    let read = match args.limit {
        Some(rows) => {
            services
                .store
                .orchestration_thread_sessions_limited(user, &args.thread_id, rows)
        }
        None => services
            .store
            .orchestration_thread_sessions(user, &args.thread_id),
    };
    to_json(&read.map_err(store_error)?)
}

fn seen(
    services: &Services,
    context: &RequestContext,
    args: SeenArgs,
) -> Result<serde_json::Value, ServiceError> {
    services
        .store
        .orchestration_thread_session_seen(
            &context.principal.user_id,
            &args.thread_id,
            &args.session_id,
            services.now_ms(),
        )
        .map_err(store_error)?;
    notify_changed_with_sink(services.events.as_ref(), &args.thread_id);
    Ok(serde_json::json!({}))
}

/// A refusal of the ledger, in the words a person reads.
fn refused(refusal: exec_domain::orchestration::refusal::ServiceRefusal) -> ServiceError {
    let message = match refusal.code {
        "already_answered" => "That question was already answered.",
        "recipient_closed" => "That agent has finished and cannot take messages.",
        "invalid_recipient" => "That agent is not part of this run.",
        "too_long_for_terminal" => "That message is too long to type into a terminal agent.",
        "inbox_full" => "That agent has too many unread messages. Try again shortly.",
        "invalid_arguments" => "That message is not valid.",
        _ => "The message could not be sent.",
    };
    ServiceError::new(refusal.code, message, refusal.retryable)
}

fn to_json<T: serde::Serialize>(value: &T) -> Result<serde_json::Value, ServiceError> {
    serde_json::to_value(value).map_err(|_| {
        ServiceError::new(
            "orchestration_unavailable",
            "Orchestration data could not be read.",
            false,
        )
    })
}

fn decode<T: for<'de> Deserialize<'de>>(payload: serde_json::Value) -> Result<T, ServiceError> {
    super::super::support::decode(payload)
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct ListArgs {
    #[serde(alias = "runId")]
    run_id: String,
    #[serde(default, alias = "workerId")]
    worker_id: Option<String>,
    #[serde(default, alias = "questionsOnly")]
    questions_only: bool,
    #[serde(default, alias = "afterSeq")]
    after_seq: Option<i64>,
    #[serde(default)]
    limit: Option<i64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct SendArgs {
    #[serde(alias = "runId")]
    run_id: String,
    to: String,
    kind: String,
    text: String,
    #[serde(default, alias = "reMessageId")]
    re_message_id: Option<String>,
    #[serde(default)]
    interrupt: bool,
    #[serde(alias = "idempotencyKey")]
    idempotency_key: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct SessionsArgs {
    #[serde(alias = "threadId")]
    thread_id: String,
    /// How many sessions to return. Absent means the sidebar's few.
    #[serde(default)]
    limit: Option<i64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct SeenArgs {
    #[serde(alias = "threadId")]
    thread_id: String,
    #[serde(alias = "sessionId")]
    session_id: String,
}
