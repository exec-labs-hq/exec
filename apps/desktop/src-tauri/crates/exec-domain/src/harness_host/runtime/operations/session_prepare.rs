//! Validation, connection admission, and artifact staging for a user turn.

use super::super::*;
use super::session_send::{SessionSendContext, SessionSendInput};

pub(crate) struct PreparedSessionSend {
    pub(super) conversation_id: String,
    pub(super) effort: Option<String>,
    pub(super) runtime: Arc<HarnessHostRuntime>,
    pub(super) user_id: String,
    pub(super) binding: ConversationBinding,
    pub(super) pasted_artifacts: Vec<PastedTextArtifact>,
    pub(super) harness_text: String,
    pub(super) display_text: String,
    pub(super) expected_binding_generation: Option<i64>,
    pub(super) approval: Option<super::plan_approval::PlanApproval>,
}

pub(crate) async fn prepare_session_send(
    SessionSendContext {
        runtime,
        user_id,
        tasks,
        sessions,
        native_caller,
    }: SessionSendContext,
    SessionSendInput {
        conversation_id,
        text,
        pasted_text_attachments,
        display_text,
        // The vendor-native reasoning effort the person selected for this message,
        // when the chosen model has a dial. Opaque here on purpose: the value came
        // from the coding agent's own catalog, and this boundary only bounds it.
        effort,
        // `continuation_ticket` is a composed Agent sessions continuation, redeemed
        // natively. See `planning/features/2026-09-07-filesystem-backed-agent-sessions.md`.
        //
        // The message text for a continuation is the native-composed handover to
        // somebody's prior session. It stays in native memory and the renderer
        // carries only this single-use handle, so the transcript location never
        // passes through the renderer on its way to the selected coding agent.
        continuation_ticket,
        request_id: _,
        expected_harness_id,
        expected_model_id,
        expected_binding_generation,
    }: SessionSendInput,
) -> Result<PreparedSessionSend, ServiceError> {
    let pasted_text_attachments = pasted_text_attachments.unwrap_or_default();

    // Redeemed before any validation, so the bounds below apply to the text
    // that will actually be sent rather than to the empty placeholder the
    // renderer supplied. A ticket that names a harness other than the
    // conversation's is refused after the binding is known, further down.
    let (continuation_harness_id, text, display_text) = match continuation_ticket {
        None => (None, text, display_text),
        Some(ticket_id) => {
            let ticket = sessions
                .take_continuation(&user_id, &ticket_id)
                .ok_or_else(continuation_unavailable)?;
            // A handover composed for a terminal is delivered by the terminal
            // path. Accepting it here would send a message to an agent the
            // person did not choose.
            let crate::agent_sessions::ContinuationDestination::Managed(harness_id) =
                ticket.destination
            else {
                return Err(continuation_unavailable());
            };
            (Some(harness_id), ticket.prompt, Some(ticket.display_text))
        }
    };
    validate_effort(effort.as_deref())?;
    if pasted_text_attachments.len() > MAX_PASTED_TEXT_ATTACHMENTS {
        return Err(ServiceError::new(
            "too_many_attachments",
            "Attach up to ten files at a time.",
            false,
        ));
    }
    if pasted_text_attachments.iter().any(|attachment| {
        attachment.text.trim().is_empty()
            || attachment.text.len() > crate::store::ledger::MAX_TEXT_BYTES
    }) {
        return Err(ServiceError::new(
            "attachment_too_large",
            "One pasted file is too large to attach.",
            false,
        ));
    }
    if text.trim().is_empty() && pasted_text_attachments.is_empty() {
        return Err(ServiceError::new(
            "empty_task",
            "Enter a task before sending it.",
            false,
        ));
    }
    if text.len() > crate::store::ledger::MAX_TEXT_BYTES {
        return Err(ServiceError::new(
            "task_too_large",
            "This task is too large to send as one message.",
            false,
        ));
    }
    let display_text = display_text.unwrap_or_else(|| text.clone());
    if display_text.trim().is_empty() || display_text.len() > crate::store::ledger::MAX_TEXT_BYTES {
        return Err(ServiceError::new(
            "task_too_large",
            "This task is too large to send as one message.",
            false,
        ));
    }

    let runtime = runtime.clone();
    require_writable_transcript(&runtime)?;
    let approval = if continuation_harness_id.is_none()
        && pasted_text_attachments.is_empty()
        && super::plan_approval::is_explicit_approval(&text)
        && super::plan_approval::is_explicit_approval(&display_text)
    {
        super::plan_approval::activate(
            &runtime,
            &tasks,
            &user_id,
            &conversation_id,
            native_caller.as_ref(),
            (
                expected_harness_id.as_deref(),
                expected_model_id.as_deref(),
                expected_binding_generation,
            ),
        )
        .await?
    } else {
        None
    };
    let expected_binding_generation = approval
        .as_ref()
        .map(|approval| approval.binding_generation)
        .or(expected_binding_generation);
    // A prompt is admitted only after its durable conversation has a native
    // attachment in this Host epoch. This is deliberately before artifacts and
    // the user turn are written, so a failed connection never records a task
    // that the coding agent could not receive.
    ensure_harness_session_connected(
        runtime.clone(),
        tasks.clone(),
        user_id.clone(),
        conversation_id.clone(),
        native_caller,
    )
    .await?;
    let (binding, _admission) =
        active_binding_with_admission(&runtime, &user_id, &conversation_id).await?;
    super::personal_engine_fence::validate_expected(
        &runtime,
        &user_id,
        &binding,
        expected_harness_id.as_deref(),
        expected_model_id.as_deref(),
        expected_binding_generation,
    )?;

    // A continuation was composed for one destination agent. Delivering it to a
    // different one would hand another vendor history it was never chosen for.
    if let Some(expected) = continuation_harness_id {
        if expected != binding.harness_id {
            return Err(continuation_unavailable());
        }
    }

    // Do filesystem work off the UI runtime. A file becomes visible only after
    // its contents are fsynced and atomically renamed into the conversation's
    // private folder.
    let artifact_store = runtime.artifacts.clone();
    let artifact_conversation_id = conversation_id.clone();
    let pasted_artifacts = tokio::task::spawn_blocking(move || {
        let now = chrono::Utc::now().timestamp();
        let mut created = Vec::with_capacity(pasted_text_attachments.len());
        for attachment in pasted_text_attachments {
            match artifact_store.store_pasted_text(&artifact_conversation_id, &attachment.text, now)
            {
                Ok(artifact) => created.push(PastedTextArtifact {
                    id: Uuid::new_v4().to_string(),
                    link_id: Uuid::new_v4().to_string(),
                    artifact,
                }),
                Err(error) => {
                    let paths = created
                        .iter()
                        .map(|created: &PastedTextArtifact| created.artifact.storage_path.clone())
                        .collect::<Vec<_>>();
                    let _ = artifact_store.remove_owned_files(&artifact_conversation_id, &paths);
                    return Err(error);
                }
            }
        }
        Ok(created)
    })
    .await
    .map_err(|_| ServiceError::internal())?
    .map_err(|_| {
        ServiceError::new(
            "attachment_unavailable",
            "The pasted file could not be prepared. Try again.",
            true,
        )
    })?;

    let harness_text = text_with_pasted_attachment_paths(text, &pasted_artifacts);
    Ok(PreparedSessionSend {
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
    })
}
