//! Opening a Canvas session (contracts 12.4.1 and 12.4.2).
//!
//! Order: eligibility, one slot, grant, then ONE startup owner task that acquires the exact bridge,
//! re-checks gate, bridge and slot with no await before the enqueue, commits the bridge and witness
//! into the slot, and only then enqueues `session.create`. The caller merely waits for that owner.
//! The slot operations are in `canvas_slots.rs`.

use super::canvas_slots::{harness_unavailable, start_timeout, Start};
use super::canvas_types::{
    canvas_owner_id, require_canvas_eligible, CanvasEffectGate, CanvasStartControl,
};
use super::*;
use crate::auth_session::AccountLease;
use crate::SubscriberId;

pub struct CanvasOpenRequest {
    pub account: AccountLease,
    pub subscriber: SubscriberId,
    pub thread_id: String,
    pub project_id: String,
    /// Native-minted run id.
    pub run_id: String,
    pub harness_id: String,
    pub model_id: Option<String>,
    pub worktree_path: String,
    pub control: CanvasStartControl,
    pub gate: CanvasEffectGate,
}

pub async fn open_canvas_session(
    runtime: Arc<HarnessHostRuntime>,
    request: CanvasOpenRequest,
) -> Result<SessionReadyResult, ServiceError> {
    validate_harness_selection(&request.harness_id, request.model_id.as_deref())?;
    // Before any slot, grant, store read beyond validation, or child.
    require_canvas_eligible(&request.harness_id)?;
    if !request.control.is_live() {
        return Err(start_timeout());
    }
    let session_id = Uuid::new_v4().to_string();
    let ledger = runtime.insert_starting_canvas_slot(&request, &session_id)?;
    let start = Start {
        request,
        session_id: session_id.clone(),
        ledger,
    };
    let secret = match runtime.canvas_mcp.issue(start.grant()) {
        Ok(secret) => secret,
        Err(error) => {
            runtime.remove_starting_owner(&session_id, &start.request.control);
            return Err(error);
        }
    };
    let remaining = start.request.control.remaining();
    let (reply, mut receiver) = tokio::sync::oneshot::channel();
    let owner_runtime = runtime.clone();
    // The owner survives this caller (and `block_on` returning). A result nobody received is closed.
    tokio::spawn(async move {
        let result = run_start(&owner_runtime, &start, secret).await;
        if let Err(Ok(_unreceived)) = reply.send(result) {
            owner_runtime
                .cleanup_canvas_after_enqueue(&start, start_timeout())
                .await;
        }
    });
    match tokio::time::timeout(remaining, &mut receiver).await {
        Ok(Ok(result)) => result,
        Ok(Err(_)) => {
            runtime.revoke_canvas_slot(&session_id);
            Err(ServiceError::internal())
        }
        Err(_) => {
            // Close first: a send after this point fails and the owner cleans up; a send before it
            // is still in the channel and is returned, with the slot untouched.
            receiver.close();
            if let Ok(result) = receiver.try_recv() {
                return result;
            }
            runtime.revoke_canvas_slot(&session_id);
            Err(start_timeout())
        }
    }
}

async fn run_start(
    runtime: &Arc<HarnessHostRuntime>,
    start: &Start,
    secret: String,
) -> Result<SessionReadyResult, ServiceError> {
    let request = &start.request;
    let user = request.account.user_id.clone();
    let booting = runtime.clone();
    let boot_user = user.clone();
    let bridge = tokio::task::spawn_blocking(move || booting.bridge(&boot_user))
        .await
        .map_err(|_| harness_unavailable())
        .and_then(|booted| booted.map_err(|_| harness_unavailable()));
    let bridge = match bridge {
        Ok(bridge) => bridge,
        Err(error) => return Err(runtime.abort_canvas_before_enqueue(start, error)),
    };
    // From here to the enqueue there is NO await: gate, bridge identity and the slot commit are one
    // synchronous window on the captured bridge.
    if !request.control.is_live() {
        return Err(runtime.abort_canvas_before_enqueue(start, start_timeout()));
    }
    if let Err(error) = (request.gate)() {
        return Err(runtime.abort_canvas_before_enqueue(start, error));
    }
    if !runtime.bridge_is_current(&user, &Arc::downgrade(&bridge)) {
        return Err(runtime.abort_canvas_before_enqueue(start, harness_unavailable()));
    }
    if !runtime.commit_canvas_bridge(start, &bridge) {
        return Err(runtime.abort_canvas_before_enqueue(start, start_timeout()));
    }
    let response = bridge
        .request(HarnessRequest::SessionCreateRequest(SessionCreateRequest {
            custom_mcp_config: None,
            harness_id: HarnessId(request.harness_id.clone()),
            model_id: request.model_id.clone(),
            op: "session.create".into(),
            session_id: start.session_id.clone(),
            // A Canvas label, distinct from the thread's chat scope and from document scopes.
            thread_id: canvas_owner_id(&request.project_id),
            worktree_path: request.worktree_path.clone(),
            transcript_protocol: Some(SessionCreateRequestTranscriptProtocol::V1),
            session_mode: Some(protocol::SessionCreateRequestSessionMode::CanvasScoped),
            planning_environment: None,
            mcp_token: Some(secret),
            file_policy: None,
        }))
        .await;
    let ready = match response {
        Ok(HarnessResponse::SessionReadyResult(ready)) => ready,
        Ok(_) => {
            let error = unexpected_response();
            return Err(runtime.cleanup_canvas_after_enqueue(start, error).await);
        }
        Err(error) => {
            let error = service_error(error);
            return Err(runtime.cleanup_canvas_after_enqueue(start, error).await);
        }
    };
    if let Err(error) = ensure_ready_binding(&ready, &start.session_id, &request.harness_id) {
        return Err(runtime.cleanup_canvas_after_enqueue(start, error).await);
    }
    if !runtime.promote_canvas_ready(&start.session_id, &request.account, &bridge) {
        return Err(runtime
            .cleanup_canvas_after_enqueue(start, start_timeout())
            .await);
    }
    if let Err(error) = (request.gate)() {
        return Err(runtime.cleanup_canvas_after_enqueue(start, error).await);
    }
    Ok(ready)
}
