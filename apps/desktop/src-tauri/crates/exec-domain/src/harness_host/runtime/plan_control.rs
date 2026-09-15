//! Plan-session send, interruption, and closure.

use super::*;

/// Send one bounded prompt into an already-open plan-scoped session.
pub async fn send_plan_session_text(
    runtime: Arc<HarnessHostRuntime>,
    user_id: String,
    plan_id: &str,
    session_id: &str,
    text: String,
) -> Result<(), ServiceError> {
    runtime.require_plan_session(&user_id, plan_id, session_id)?;
    match runtime
        .request(
            user_id,
            HarnessRequest::SessionSendRequest(SessionSendRequest {
                exec_turn_id: Uuid::new_v4().to_string(),
                op: "session.send".into(),
                session_id: session_id.to_owned(),
                text,
                // A plan turn is authored by the surface, not composed by a
                // person at an effort control, so it keeps the thread's effort.
                effort: None,
            }),
        )
        .await?
    {
        HarnessResponse::AcknowledgedResult(_) => Ok(()),
        _ => Err(unexpected_response()),
    }
}

/// Ask a session to abandon its current turn, without closing it.
///
/// Best effort by design: an adapter that cannot be interrupted is still closed
/// immediately afterwards, and closing is what actually proves the agent can no
/// longer write.
pub async fn interrupt_plan_session(
    runtime: Arc<HarnessHostRuntime>,
    user_id: &str,
    session_id: &str,
) {
    let _ = runtime
        .request_if_running(
            user_id,
            HarnessRequest::SessionInterruptRequest(SessionInterruptRequest {
                op: "session.interrupt".into(),
                session_id: session_id.to_owned(),
            }),
        )
        .await;
}

/// Close one scoped session, and forget it only once closure is proven.
///
/// Idempotent for a session that is genuinely closed, and retryable for one
/// that is not. The ownership record is what makes a retry reach the agent at
/// all: dropping it after a failed close turns the next attempt into "unknown
/// session", which is reported as success and lets a caller restore a file that
/// an agent may still be writing.
///
/// A Host that is not running for this account is proof of closure by a
/// different route - the process that owned the agent is gone - so that case
/// forgets the session as well.
///
/// The cost of this ordering is that a session whose close keeps failing holds
/// its capacity slot until it succeeds. That is the correct direction to be
/// wrong in: a leaked slot is visible and bounded, while a falsely closed agent
/// is neither.
pub async fn close_plan_session(
    runtime: Arc<HarnessHostRuntime>,
    user_id: &str,
    session_id: &str,
) -> Result<(), ServiceError> {
    let outcome = runtime
        .request_if_running(
            user_id,
            HarnessRequest::SessionCloseRequest(SessionCloseRequest {
                op: "session.close".into(),
                session_id: session_id.to_owned(),
            }),
        )
        .await;
    match outcome {
        Ok(Some(Err(error))) | Err(error) => Err(error),
        Ok(Some(Ok(HarnessResponse::AcknowledgedResult(_))) | None) => {
            runtime.audit_plan_session(session_id).await;
            runtime.remove_plan_session(session_id);
            runtime.unwatch_review_session(session_id);
            runtime.forget_session(session_id);
            Ok(())
        }
        // A close that answered with something else is not an acknowledged
        // close, so it may not retire the session either.
        Ok(Some(Ok(_))) => Err(unexpected_response()),
    }
}
