//! Conversation-scoped Harness Host stream operations.

use exec_domain::harness_host::runtime::operations::{
    session_interaction, session_lifecycle,
    session_send::{self, SessionSendContext, SessionSendInput},
};
use exec_domain::harness_host::runtime::PastedTextAttachmentInput;
use exec_domain::orchestration;
use exec_domain::reliability::ServiceError;
use exec_domain::VerifiedPrincipal;
use serde::Deserialize;

use super::super::support::{decode, to_json, unsupported};
use crate::services::Services;

pub(super) fn dispatch(
    services: &Services,
    principal: VerifiedPrincipal,
    name: &str,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    let runtime = services.harness.clone();
    let user_id = principal.user_id.clone();
    match name {
        "harness_session_create" => {
            let args: CreateArgs = decode(payload)?;
            // The chat a person opens is the top of the delegation tree. Mint its
            // root capability here, bound to a server-owned conversation id, so
            // its coding agent can start and coordinate workers through the same
            // execctl door every worker uses. A minting hiccup must never keep a
            // chat from opening, so a failure degrades to a chat without it.
            let conversation_id = uuid::Uuid::new_v4().to_string();
            let delegation = services
                .delegations
                .issue_root(principal, args.thread_id.clone(), conversation_id.clone())
                .ok();
            to_json(
                &services
                    .runtime
                    .block_on(session_lifecycle::harness_session_create(
                        runtime,
                        services.tasks.clone(),
                        user_id,
                        args.thread_id,
                        args.harness_id,
                        args.model_id,
                        conversation_id,
                        delegation,
                    ))?,
            )
        }
        "harness_session_resume" => {
            let args: ConversationArgs = decode(payload)?;
            to_json(
                &services
                    .runtime
                    .block_on(session_lifecycle::harness_session_resume(
                        runtime,
                        services.tasks.clone(),
                        user_id,
                        args.conversation_id,
                    ))?,
            )
        }
        "harness_session_interrupt" => {
            let args: ConversationArgs = decode(payload)?;
            let conversation_id = args.conversation_id;
            let interrupt =
                services
                    .runtime
                    .block_on(session_lifecycle::harness_session_interrupt(
                        runtime,
                        user_id.clone(),
                        conversation_id.clone(),
                    ));
            let settled =
                services
                    .runtime
                    .block_on(orchestration::stop_workers_for_conversation(
                        services.events.as_ref(),
                        services.harness.clone(),
                        services.store.clone(),
                        services.ptys.clone(),
                        user_id,
                        conversation_id,
                    ))?;
            for worker in settled {
                services
                    .delegations
                    .revoke_worker(&worker.worker_id, worker.generation);
            }
            to_json(&interrupt?)
        }
        "harness_session_close" => {
            let args: ConversationArgs = decode(payload)?;
            to_json(
                &services
                    .runtime
                    .block_on(session_lifecycle::harness_session_close(
                        runtime,
                        user_id,
                        args.conversation_id,
                    ))?,
            )
        }
        "harness_session_send" => {
            let args: SendArgs = decode(payload)?;
            to_json(
                &services
                    .runtime
                    .block_on(session_send::harness_session_send(
                        SessionSendContext {
                            runtime,
                            user_id,
                            tasks: services.tasks.clone(),
                            sessions: services.agent_sessions.clone(),
                        },
                        SessionSendInput {
                            conversation_id: args.conversation_id,
                            text: args.text,
                            pasted_text_attachments: args.pasted_text_attachments,
                            display_text: args.display_text,
                            effort: args.effort,
                            continuation_ticket: args.continuation_ticket,
                        },
                    ))?,
            )
        }
        "harness_session_invoke_command" => {
            let args: InvokeArgs = decode(payload)?;
            to_json(&services.runtime.block_on(
                session_interaction::harness_session_invoke_command(
                    runtime,
                    user_id,
                    args.conversation_id,
                    args.command_id,
                    args.command_slash,
                    args.argument_text,
                ),
            )?)
        }
        "harness_session_respond" => {
            let args: RespondArgs = decode(payload)?;
            to_json(
                &services
                    .runtime
                    .block_on(session_interaction::harness_session_respond(
                        runtime,
                        user_id,
                        args.conversation_id,
                        args.native_request_id,
                        args.response,
                    ))?,
            )
        }
        other => Err(unsupported(other)),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct CreateArgs {
    thread_id: String,
    harness_id: String,
    model_id: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct ConversationArgs {
    conversation_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct SendArgs {
    conversation_id: String,
    text: String,
    pasted_text_attachments: Option<Vec<PastedTextAttachmentInput>>,
    display_text: Option<String>,
    effort: Option<String>,
    continuation_ticket: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct InvokeArgs {
    conversation_id: String,
    command_id: String,
    command_slash: String,
    argument_text: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct RespondArgs {
    conversation_id: String,
    native_request_id: String,
    response: serde_json::Value,
}
