//! Durable turn recording and native delivery for a prepared user turn.

use super::super::*;
use super::session_prepare::{prepare_session_send, PreparedSessionSend};
use super::session_send_request::{replay_result, SendIdentity};
use crate::store::ledger::RequestedSendState;

/// Dependencies that the native adapter resolves once for a session send.
pub struct SessionSendContext {
    pub runtime: Arc<HarnessHostRuntime>,
    pub user_id: String,
    pub tasks: Arc<TaskService>,
    pub sessions: Arc<crate::agent_sessions::AgentSessionService>,
    pub native_caller: Option<UserMcpCaller>,
}

/// Renderer-supplied data for one session send.
pub struct SessionSendInput {
    pub conversation_id: String,
    pub text: String,
    pub pasted_text_attachments: Option<Vec<PastedTextAttachmentInput>>,
    pub display_text: Option<String>,
    pub effort: Option<String>,
    pub continuation_ticket: Option<String>,
    pub request_id: Option<String>,
    pub expected_harness_id: Option<String>,
    pub expected_model_id: Option<String>,
    pub expected_binding_generation: Option<i64>,
}

pub async fn harness_session_send(
    context: SessionSendContext,
    input: SessionSendInput,
) -> Result<AcknowledgedResult, ServiceError> {
    let request = SendIdentity::parse(&input)?;
    if let Some(request) = &request {
        if let Some(result) = request.replay(&context, &input.conversation_id).await? {
            return Ok(result);
        }
    }
    deliver_prepared_session_send(prepare_session_send(context, input).await?, request).await
}

async fn deliver_prepared_session_send(
    PreparedSessionSend {
        conversation_id,
        effort,
        runtime,
        user_id,
        binding,
        pasted_artifacts,
        harness_text,
        display_text,
        expected_binding_generation,
        approval,
    }: PreparedSessionSend,
    request: Option<SendIdentity>,
) -> Result<AcknowledgedResult, ServiceError> {
    // Held until the agent has acknowledged the turn, so a second request cannot slip in between.
    let admitted = async {
        let claim = match approval {
            Some(approval) => approval.claim,
            None => runtime.claim_send(&user_id, &conversation_id).await?,
        };
        super::personal_engine_fence::validate_prepared(&runtime, &user_id, &binding).await?;
        super::personal_engine_fence::validate_expected(
            &runtime,
            &user_id,
            &binding,
            None,
            None,
            expected_binding_generation,
        )?;
        Ok::<_, ServiceError>(claim)
    }
    .await;
    let _claim = match admitted {
        Ok(claim) => claim,
        Err(error) => {
            remove_staged(&runtime, &conversation_id, &pasted_artifacts).await;
            return Err(error);
        }
    };
    let item_id = request
        .as_ref()
        .map(|request| request.id.clone())
        .unwrap_or_else(|| Uuid::new_v4().to_string());
    let turn_id = request
        .as_ref()
        .map(|request| request.id.clone())
        .unwrap_or_else(|| Uuid::new_v4().to_string());
    let append_store = runtime.store.clone();
    let append_user_id = user_id.clone();
    let append_conversation_id = conversation_id.clone();
    let append_text = display_text;
    let append_harness_id = binding.harness_id.clone();
    let append_model_id = binding.selected_model_id.clone();
    let append_adapter_version = binding.adapter_version.clone();
    let append_turn_id = turn_id.clone();
    let append_artifacts = pasted_artifacts.clone();
    let ledger_result = run_ledger(move || {
        let now = chrono::Utc::now().timestamp();
        let attachment_paths = append_artifacts
            .iter()
            .map(|attachment| {
                attachment
                    .artifact
                    .storage_path
                    .to_string_lossy()
                    .into_owned()
            })
            .collect::<Vec<_>>();
        let attachments = append_artifacts
            .iter()
            .zip(&attachment_paths)
            .map(|(attachment, storage_path)| NewUserAttachment {
                id: &attachment.id,
                link_id: &attachment.link_id,
                sha256: &attachment.artifact.sha256,
                byte_count: attachment.artifact.byte_count,
                media_type: "text/plain",
                storage_path,
            })
            .collect::<Vec<_>>();
        let input = BeginUserTurn {
            item: AppendItem {
                id: &item_id,
                conversation_id: &append_conversation_id,
                user_id: &append_user_id,
                source: ItemSource::User,
                kind: ItemKind::UserMessage,
                native_event_id: None,
                turn_id: None,
                parent_item_id: None,
                content_origin: ContentOrigin::HumanProvided,
                rights_basis: "user_authored",
                text_content: Some(&append_text),
                payload_json: None,
                now,
            },
            turn: NewTurn {
                id: &append_turn_id,
                conversation_id: &append_conversation_id,
                user_item_id: &item_id,
                native_turn_id: None,
                harness_id: &append_harness_id,
                model_id: append_model_id.as_deref(),
                adapter_version: append_adapter_version.as_deref(),
                now,
            },
        };
        if let Some(request) = request {
            append_store.begin_requested_user_turn(
                input,
                &attachments,
                &request.id,
                &request.body_sha256,
            )
        } else {
            append_store.begin_user_turn_with_attachments(input, &attachments)?;
            Ok(RequestedSendState::New)
        }
    })
    .await;
    if !matches!(&ledger_result, Ok(RequestedSendState::New)) {
        remove_staged(&runtime, &conversation_id, &pasted_artifacts).await;
        return ledger_result.and_then(|state| replay_result(state, &conversation_id));
    }

    let response = runtime
        .clone()
        .request(
            user_id.clone(),
            HarnessRequest::SessionSendRequest(SessionSendRequest {
                exec_turn_id: turn_id.clone(),
                op: "session.send".into(),
                session_id: conversation_id,
                text: harness_text,
                effort,
            }),
        )
        .await;
    match response {
        Ok(HarnessResponse::AcknowledgedResult(result)) => Ok(result),
        Ok(_) => {
            complete_failed_turn(runtime.store.clone(), turn_id).await;
            Err(unexpected_response())
        }
        Err(error) => {
            complete_failed_turn(runtime.store.clone(), turn_id).await;
            Err(error)
        }
    }
}

async fn remove_staged(runtime: &HarnessHostRuntime, id: &str, pasted: &[PastedTextArtifact]) {
    let store = runtime.artifacts.clone();
    let id = id.to_owned();
    let paths = pasted
        .iter()
        .map(|item| item.artifact.storage_path.clone())
        .collect::<Vec<_>>();
    let _ = tokio::task::spawn_blocking(move || store.remove_owned_files(&id, &paths)).await;
}
