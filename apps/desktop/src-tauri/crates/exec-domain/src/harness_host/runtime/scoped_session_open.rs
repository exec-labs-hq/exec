//! Scoped-session admission for document editing and workspace review.

use super::*;

/// Cancellation retains admission until bounded cleanup proves closure.
/// The response receiver separately reclaims native sessions that arrive late.
struct OpeningSessionGuard {
    runtime: Arc<HarnessHostRuntime>,
    user_id: String,
    session_id: String,
    armed: bool,
}

impl Drop for OpeningSessionGuard {
    fn drop(&mut self) {
        if !self.armed {
            return;
        }
        if let Ok(handle) = tokio::runtime::Handle::try_current() {
            let (runtime, user, session) = (
                self.runtime.clone(),
                self.user_id.clone(),
                self.session_id.clone(),
            );
            handle.spawn(async move {
                let _ = reap_scoped_session(runtime, &user, &session).await;
            });
        }
    }
}

/// A bounded cleanup owner retains admission until closure is physically proven.
pub(crate) async fn reap_scoped_session(
    runtime: Arc<HarnessHostRuntime>,
    user: &str,
    session: &str,
) -> bool {
    tokio::time::timeout(Duration::from_secs(90), async {
        let _ = tokio::time::timeout(
            Duration::from_secs(5),
            interrupt_scoped_session(runtime.clone(), user, session),
        )
        .await;
        for attempt in 0..30 {
            if close_scoped_session(runtime.clone(), user, session)
                .await
                .is_ok()
            {
                return true;
            }
            tokio::time::sleep(Duration::from_millis(100 * (attempt + 1).min(10))).await;
        }
        false
    })
    .await
    .unwrap_or(false)
}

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
    open_scoped_session_with_id(
        runtime,
        user_id,
        owner_id,
        scope_id,
        working_directory,
        harness_id,
        model_id,
        kind,
        session_watch,
        Uuid::new_v4().to_string(),
    )
    .await
}

#[allow(clippy::too_many_arguments)]
pub(crate) async fn open_scoped_session_with_id(
    runtime: Arc<HarnessHostRuntime>,
    user_id: String,
    owner_id: String,
    scope_id: String,
    working_directory: String,
    harness_id: String,
    model_id: Option<String>,
    kind: ScopedSessionKind,
    session_watch: Option<&mut Option<UnboundedReceiver<ScopedSessionSignal>>>,
    session_id: String,
) -> Result<SessionReadyResult, ServiceError> {
    validate_harness_selection(&harness_id, model_id.as_deref())?;
    let mut opening_guard = OpeningSessionGuard {
        runtime: runtime.clone(),
        user_id: user_id.clone(),
        session_id: session_id.clone(),
        armed: true,
    };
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
            opening_guard.armed = false;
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
            opening_guard.armed = false;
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
            return Err(error);
        }
        Err(error) => {
            return Err(error);
        }
    };
    ensure_ready_binding(&ready, &session_id, &harness_id)?;
    opening_guard.armed = false;
    Ok(ready)
}

#[cfg(test)]
#[path = "scoped_session_cancellation_tests.rs"]
mod cancellation_tests;
