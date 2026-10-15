//! Canvas live controls after ready: send and respond (contracts 12.4.2).
//!
//! These are NOT the scoped-session functions: those call `runtime.request`, which can boot a
//! replacement Host. They dispatch only on the bridge captured in the slot. Interrupt and close are
//! cleanup and live in `canvas_control.rs`.

use super::canvas_types::{
    canvas_owner_id, canvas_unavailable, CanvasMcpGrantRequest, CanvasPhase,
};
use super::document_decisions::begin_canvas_response;
use super::*;
use crate::auth_session::AccountLease;

fn grant_request(
    account: &AccountLease,
    thread_id: &str,
    project_id: &str,
    run_id: &str,
    session_id: &str,
) -> CanvasMcpGrantRequest {
    CanvasMcpGrantRequest {
        account: account.clone(),
        thread_id: thread_id.to_owned(),
        project_id: project_id.to_owned(),
        run_id: run_id.to_owned(),
        harness_session_id: session_id.to_owned(),
    }
}

impl HarnessHostRuntime {
    /// A live grant, the exact `Ready` slot and the bridge captured in it (never a booting one).
    fn ready_canvas_bridge(
        &self,
        request: &CanvasMcpGrantRequest,
    ) -> Result<Arc<HarnessHostBridge>, ServiceError> {
        if !self.canvas_session_is_admitted(request) {
            return Err(canvas_unavailable());
        }
        let binding = self
            .canvas_binding_for(request)
            .filter(|binding| binding.phase == CanvasPhase::Ready)
            .ok_or_else(canvas_unavailable)?;
        let weak = binding.bridge.ok_or_else(canvas_unavailable)?;
        self.running_bridge_exact(&request.account.user_id, &weak)
    }
}

/// The first send of a slot also marks it `prompted` (the effect gate), under the slot lock, on the
/// captured bridge, before the request is enqueued.
#[allow(clippy::too_many_arguments)]
pub async fn send_canvas_session_text(
    runtime: Arc<HarnessHostRuntime>,
    account: &AccountLease,
    thread_id: &str,
    project_id: &str,
    run_id: &str,
    session_id: &str,
    text: String,
    effort: Option<String>,
) -> Result<(), ServiceError> {
    let request = grant_request(account, thread_id, project_id, run_id, session_id);
    let bridge = runtime.ready_canvas_bridge(&request)?;
    if !runtime.mark_canvas_prompted(&request, &bridge) {
        return Err(canvas_unavailable());
    }
    let sent = bridge
        .request(HarnessRequest::SessionSendRequest(SessionSendRequest {
            exec_turn_id: Uuid::new_v4().to_string(),
            op: "session.send".into(),
            session_id: session_id.to_owned(),
            text,
            effort,
        }))
        .await
        .map_err(service_error)?;
    match sent {
        HarnessResponse::AcknowledgedResult(_) => Ok(()),
        _ => Err(unexpected_response()),
    }
}

#[allow(clippy::too_many_arguments)]
pub async fn respond_canvas_session(
    runtime: Arc<HarnessHostRuntime>,
    account: &AccountLease,
    thread_id: &str,
    project_id: &str,
    run_id: &str,
    session_id: &str,
    native_request_id: String,
    response: Value,
) -> Result<AcknowledgedResult, ServiceError> {
    let request = grant_request(account, thread_id, project_id, run_id, session_id);
    let bridge = runtime.ready_canvas_bridge(&request)?;
    let forwarded = {
        let mut sessions = runtime
            .scoped_sessions
            .lock()
            .map_err(|_| ServiceError::internal())?;
        let owner = sessions
            .get_mut(session_id)
            .filter(|owner| {
                owner.user_id == account.user_id
                    && owner.owner_id == canvas_owner_id(project_id)
                    && owner.canvas.as_ref().is_some_and(|binding| {
                        binding.account_epoch == account.epoch
                            && binding.thread_id == thread_id
                            && binding.run_id == run_id
                            && binding.phase == CanvasPhase::Ready
                    })
            })
            .ok_or_else(canvas_unavailable)?;
        begin_canvas_response(owner, &native_request_id, &response)?
    };
    let result = bridge
        .request(HarnessRequest::SessionRespondRequest(
            SessionRespondRequest {
                native_request_id: native_request_id.clone(),
                op: "session.respond".into(),
                response: StringUnknownRecord(forwarded),
                session_id: session_id.into(),
            },
        ))
        .await
        .map_err(service_error);
    let acknowledged = match result {
        Ok(HarnessResponse::AcknowledgedResult(result))
            if result.session_id.as_deref() == Some(session_id) =>
        {
            Ok(result)
        }
        Ok(_) => Err(unexpected_response()),
        Err(error) => Err(error),
    };
    let mut sessions = runtime
        .scoped_sessions
        .lock()
        .map_err(|_| ServiceError::internal())?;
    if let Some(owner) = sessions.get_mut(session_id) {
        if acknowledged.is_ok() {
            owner.pending_decisions.remove(&native_request_id);
        } else if let Some(pending) = owner.pending_decisions.get_mut(&native_request_id) {
            pending.responding = false;
        }
    }
    acknowledged
}
