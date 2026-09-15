//! Plan and document scoped-session admission.

use super::*;

/// Open one short-lived plan-scoped session.
///
/// Shared by the renderer command above and the native review coordinator, so
/// there is exactly one admission path: one capacity check, one ownership
/// registration, and one reclaim on every failure. A second copy of this
/// sequence is how a session gets created and then abandoned with nobody able
/// to close it.
///
/// `review_watch` is set only by the coordinator. When present the session's
/// turn outcome is routed to a native watcher instead of the renderer, and the
/// receiver is returned to the caller through the passed-in slot so it is
/// registered strictly before Host admission.
#[allow(clippy::too_many_arguments)]
pub async fn open_plan_session(
    runtime: Arc<HarnessHostRuntime>,
    user_id: String,
    plan_id: String,
    repository_id: Option<String>,
    harness_id: String,
    model_id: Option<String>,
    review_watch: Option<&mut Option<UnboundedReceiver<ReviewSessionSignal>>>,
) -> Result<SessionReadyResult, ServiceError> {
    let audit_repository = repository_id.is_some();
    let scope = match repository_id {
        Some(repository_id) => {
            owned_plan_repository(
                runtime.store.clone(),
                user_id.clone(),
                plan_id.clone(),
                repository_id,
            )
            .await?
        }
        None => {
            owned_plan_implementation_worktree(
                runtime.store.clone(),
                user_id.clone(),
                plan_id.clone(),
            )
            .await?
        }
    };
    open_scoped_session(
        runtime,
        user_id,
        plan_id,
        scope.scope_id,
        scope.working_directory,
        harness_id,
        model_id,
        ScopedSessionKind::Plan,
        audit_repository,
        review_watch,
    )
    .await
}

/// Open one short-lived session in a caller-chosen working directory.
///
/// Plan work resolves that directory from the plan's own execution scope. A
/// workspace review passes its `.git`-free export instead, which is the whole
/// point: the reviewer's working directory is the exported source, and nothing
/// hands it the repository the export came from.
///
/// `owner_id` is the ownership key the session is later checked against - a
/// plan id, a review batch id, or the thread that owns a Markdown document. It
/// never becomes a path.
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
    audit_repository: bool,
    review_watch: Option<&mut Option<UnboundedReceiver<ReviewSessionSignal>>>,
) -> Result<SessionReadyResult, ServiceError> {
    validate_harness_selection(&harness_id, model_id.as_deref())?;
    let plan_id = owner_id;
    let scope = PlanExecutionTarget {
        scope_id,
        working_directory,
    };
    let repository_audit = if audit_repository {
        let path = PathBuf::from(&scope.working_directory);
        let fingerprint = crate::git::repository_fingerprint(&path)
            .await
            .map_err(|_| {
                ServiceError::new(
                    "plan_repository_unavailable",
                    "Exec could not verify that this project is safe to inspect.",
                    true,
                )
            })?;
        Some(RepositoryAudit { path, fingerprint })
    } else {
        None
    };
    let session_id = Uuid::new_v4().to_string();
    if let Some(slot) = review_watch {
        *slot = Some(runtime.watch_review_session(&session_id));
    }
    {
        let mut sessions = runtime
            .plan_sessions
            .lock()
            .map_err(|_| ServiceError::internal())?;
        if sessions.len() >= MAX_ACTIVE_PLAN_SESSIONS {
            drop(sessions);
            runtime.unwatch_review_session(&session_id);
            return Err(ServiceError::new(
                "plan_session_capacity",
                "Too many plan requests are already running. Finish one and try again.",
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
            runtime.unwatch_review_session(&session_id);
            return Err(ServiceError::new(
                "document_session_active",
                "An agent is already editing a document. Wait for it to finish.",
                true,
            ));
        }
        sessions.insert(
            session_id.clone(),
            PlanSessionOwnership {
                user_id: user_id.clone(),
                plan_id: plan_id.clone(),
                harness_id: harness_id.clone(),
                kind,
                repository_audit,
            },
        );
    }

    let response = runtime
        .clone()
        .request(
            user_id.clone(),
            HarnessRequest::SessionCreateRequest(SessionCreateRequest {
                harness_id: HarnessId(harness_id.clone()),
                model_id,
                op: "session.create".into(),
                plan_policy: (kind == ScopedSessionKind::Plan).then(plan_tool_policy),
                session_id: session_id.clone(),
                thread_id: scope.scope_id,
                worktree_path: scope.working_directory,
                transcript_protocol: Some(SessionCreateRequestTranscriptProtocol::V1),
                delegation_environment: None,
            }),
        )
        .await;
    let ready = match response {
        Ok(HarnessResponse::SessionReadyResult(ready)) => ready,
        Ok(_) => {
            let error = unexpected_response();
            reclaim_unacknowledged_session(&runtime, &user_id, &session_id, &error).await;
            runtime.remove_plan_session(&session_id);
            runtime.unwatch_review_session(&session_id);
            return Err(error);
        }
        Err(error) => {
            reclaim_unacknowledged_session(&runtime, &user_id, &session_id, &error).await;
            runtime.remove_plan_session(&session_id);
            runtime.unwatch_review_session(&session_id);
            return Err(error);
        }
    };
    if let Err(error) = ensure_ready_binding(&ready, &session_id, &harness_id) {
        reclaim_unacknowledged_session(&runtime, &user_id, &session_id, &error).await;
        runtime.remove_plan_session(&session_id);
        runtime.unwatch_review_session(&session_id);
        return Err(error);
    }
    Ok(ready)
}
