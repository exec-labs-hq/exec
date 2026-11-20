//! session interaction operation bodies.

use super::super::*;

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SessionCommandInput {
    pub conversation_id: String,
    pub command_id: String,
    pub command_slash: String,
    pub argument_text: Option<String>,
    pub expected_harness_id: Option<String>,
    pub expected_model_id: Option<String>,
    pub expected_binding_generation: Option<i64>,
}

pub async fn harness_session_invoke_command(
    runtime: Arc<HarnessHostRuntime>,
    user_id: String,
    input: SessionCommandInput,
) -> Result<AcknowledgedResult, ServiceError> {
    let SessionCommandInput {
        conversation_id,
        command_id,
        command_slash,
        argument_text,
        expected_harness_id,
        expected_model_id,
        expected_binding_generation,
    } = input;
    if command_id.is_empty() || command_id.len() > 256 {
        return Err(ServiceError::new(
            "invalid_command",
            "Choose a command offered by the coding agent.",
            false,
        ));
    }
    if argument_text
        .as_deref()
        .is_some_and(|text| text.len() > crate::store::ledger::MAX_TEXT_BYTES)
    {
        return Err(ServiceError::new(
            "command_too_large",
            "This command input is too large.",
            false,
        ));
    }
    let runtime = runtime.clone();
    require_writable_transcript(&runtime)?;
    let (binding, _admission) =
        active_binding_with_admission(&runtime, &user_id, &conversation_id).await?;
    let _claim = runtime.claim_send(&user_id, &conversation_id).await?;
    super::personal_engine_fence::validate_prepared(&runtime, &user_id, &binding).await?;
    super::personal_engine_fence::validate_expected(
        &runtime,
        &user_id,
        &binding,
        expected_harness_id.as_deref(),
        expected_model_id.as_deref(),
        expected_binding_generation,
    )?;

    let command_text = native_command_text(&command_slash, argument_text.as_deref())?;
    let item_id = Uuid::new_v4().to_string();
    let turn_id = Uuid::new_v4().to_string();
    let append_store = runtime.store.clone();
    let append_user_id = user_id.clone();
    let append_conversation_id = conversation_id.clone();
    let append_harness_id = binding.harness_id.clone();
    let append_model_id = binding.selected_model_id.clone();
    let append_adapter_version = binding.adapter_version.clone();
    let append_turn_id = turn_id.clone();
    run_ledger(move || {
        let now = chrono::Utc::now().timestamp();
        append_store.begin_user_turn(BeginUserTurn {
            item: AppendItem {
                id: &item_id,
                conversation_id: &append_conversation_id,
                user_id: &append_user_id,
                source: ItemSource::User,
                kind: ItemKind::Command,
                native_event_id: None,
                turn_id: None,
                parent_item_id: None,
                content_origin: ContentOrigin::HumanProvided,
                rights_basis: "user_authored",
                text_content: Some(&command_text),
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
        })?;
        Ok(())
    })
    .await?;

    let response = runtime
        .clone()
        .request(
            user_id.clone(),
            HarnessRequest::SessionInvokeCommandRequest(SessionInvokeCommandRequest {
                argument_text,
                command_id,
                command_slash,
                exec_turn_id: turn_id.clone(),
                op: "session.invoke_command".into(),
                session_id: binding.id,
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

pub async fn harness_session_respond(
    runtime: Arc<HarnessHostRuntime>,
    user_id: String,
    conversation_id: String,
    native_request_id: String,
    response: Value,
) -> Result<AcknowledgedResult, ServiceError> {
    if native_request_id.trim().is_empty() || native_request_id.len() > 256 {
        return Err(ServiceError::new(
            "invalid_decision",
            "Choose one of the options requested by the coding agent.",
            false,
        ));
    }
    let response_object = response.as_object().cloned().ok_or_else(|| {
        ServiceError::new(
            "invalid_decision",
            "This response could not be sent to the coding agent.",
            false,
        )
    })?;
    let payload_json = serde_json::to_string(&serde_json::json!({
        "nativeRequestId": native_request_id,
        "response": response,
    }))
    .map_err(|_| {
        ServiceError::new(
            "invalid_decision",
            "This response could not be recorded.",
            false,
        )
    })?;
    if payload_json.len() > crate::store::ledger::MAX_PAYLOAD_BYTES {
        return Err(ServiceError::new(
            "decision_too_large",
            "This response is too large to send.",
            false,
        ));
    }

    let runtime = runtime.clone();
    let (_binding, _admission) =
        active_binding_with_admission(&runtime, &user_id, &conversation_id).await?;

    let response = runtime
        .clone()
        .request(
            user_id.clone(),
            HarnessRequest::SessionRespondRequest(SessionRespondRequest {
                native_request_id: native_request_id.clone(),
                op: "session.respond".into(),
                response: StringUnknownRecord(response_object),
                session_id: conversation_id.clone(),
            }),
        )
        .await;
    let acknowledged = match response {
        Ok(HarnessResponse::AcknowledgedResult(result)) => result,
        Ok(_) => return Err(unexpected_response()),
        Err(error) => return Err(error),
    };

    let response_item_id = Uuid::new_v4().to_string();
    let native_event_id = format!("response:{native_request_id}");
    let response_text = decision_text(&payload_json);
    let append_store = runtime.store.clone();
    let append_conversation_id = conversation_id;
    run_ledger(move || {
        append_store
            .append_item(AppendItem {
                id: &response_item_id,
                conversation_id: &append_conversation_id,
                user_id: &user_id,
                source: ItemSource::User,
                kind: ItemKind::ApprovalResponse,
                native_event_id: Some(&native_event_id),
                turn_id: None,
                parent_item_id: None,
                content_origin: ContentOrigin::HumanProvided,
                rights_basis: "user_authored",
                text_content: response_text.as_deref(),
                payload_json: Some(&payload_json),
                now: chrono::Utc::now().timestamp(),
            })
            .map(|_| ())
    })
    .await?;

    Ok(acknowledged)
}
