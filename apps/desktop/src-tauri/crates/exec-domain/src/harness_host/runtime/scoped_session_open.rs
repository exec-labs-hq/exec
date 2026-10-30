//! Scoped-session admission for document editing and workspace review.

use super::*;

/// Open one short-lived session in a caller-chosen working directory.
///
/// A workspace review passes its `.git`-free export, while a document session
/// uses its checked-out repository worktree.
///
/// `owner_id` is an opaque ownership key, such as a review batch or document
/// thread. It never becomes a path.
#[allow(clippy::too_many_arguments)]
pub async fn open_scoped_session(
    runtime: Arc<HarnessHostRuntime>,
    user_id: String,
    owner_id: String,
    scope_id: String,
    working_directory: String,
    harness_id: String,
    model_id: Option<String>,
    kind: ScopedSessionKind,
    session_watch: Option<&mut Option<UnboundedReceiver<ScopedSessionSignal>>>,
) -> Result<SessionReadyResult, ServiceError> {
    validate_harness_selection(&harness_id, model_id.as_deref())?;
    let session_id = Uuid::new_v4().to_string();
    if let Some(slot) = session_watch {
        *slot = Some(runtime.watch_scoped_session(&session_id));
    }
    {
        let mut sessions = runtime
            .scoped_sessions
            .lock()
            .map_err(|_| ServiceError::internal())?;
        if sessions.len() >= MAX_ACTIVE_SCOPED_SESSIONS {
            drop(sessions);
            runtime.unwatch_scoped_session(&session_id);
            return Err(ServiceError::new(
                "scoped_session_capacity",
                "Too many scoped agent sessions are already running. Finish one and try again.",
                true,
            ));
        }
        // The document singleton is decided here, inside the same lock that
        // admits the session. Deciding it in the renderer only holds for one
        // window of one renderer process, and a reload leaves an orphan that a
        // second turn would then run alongside.
        if kind == ScopedSessionKind::Document
            && sessions
                .values()
                .any(|owner| owner.user_id == user_id && owner.kind == ScopedSessionKind::Document)
        {
            drop(sessions);
            runtime.unwatch_scoped_session(&session_id);
            return Err(ServiceError::new(
                "document_session_active",
                "An agent is already editing a document. Wait for it to finish.",
                true,
            ));
        }
        sessions.insert(
            session_id.clone(),
            ScopedSessionOwnership {
                user_id: user_id.clone(),
                owner_id,
                harness_id: harness_id.clone(),
                kind,
                pending_decisions: HashMap::new(),
                canvas: None,
            },
        );
    }

    let response = runtime
        .clone()
        .request(
            user_id.clone(),
            HarnessRequest::SessionCreateRequest(SessionCreateRequest {
                custom_mcp_config: None,
                harness_id: HarnessId(harness_id.clone()),
                model_id,
                op: "session.create".into(),
                session_id: session_id.clone(),
                thread_id: scope_id,
                worktree_path: working_directory,
                transcript_protocol: Some(SessionCreateRequestTranscriptProtocol::V1),
                session_mode: (kind == ScopedSessionKind::MemoryLesson)
                    .then_some(protocol::SessionCreateRequestSessionMode::ToolFreeOutput),
                planning_environment: None,
                mcp_token: None,
                file_policy: None,
            }),
        )
        .await;
    let ready = match response {
        Ok(HarnessResponse::SessionReadyResult(ready)) => ready,
        Ok(_) => {
            let error = unexpected_response();
            reclaim_unacknowledged_session(&runtime, &user_id, &session_id, &error).await;
            runtime.remove_scoped_session(&session_id);
            runtime.unwatch_scoped_session(&session_id);
            return Err(error);
        }
        Err(error) => {
            reclaim_unacknowledged_session(&runtime, &user_id, &session_id, &error).await;
            runtime.remove_scoped_session(&session_id);
            runtime.unwatch_scoped_session(&session_id);
            return Err(error);
        }
    };
    if let Err(error) = ensure_ready_binding(&ready, &session_id, &harness_id) {
        reclaim_unacknowledged_session(&runtime, &user_id, &session_id, &error).await;
        runtime.remove_scoped_session(&session_id);
        runtime.unwatch_scoped_session(&session_id);
        return Err(error);
    }
    Ok(ready)
}
