//! Canvas cleanup controls: interrupt and close (contracts 12.4.2).
//!
//! Close is cleanup: it needs no live grant and mints no principal. It dispatches only on the bridge
//! captured in the slot, and closure is proven only by a correlated acknowledgement from that epoch, by
//! both physical stop facts of that epoch, or by the slot never having enqueued a create. Send and
//! respond are live effects in `canvas_live.rs`.

use super::super::bridge::StopProof;
use super::canvas_binding::CleanupLedger;
use super::canvas_cleanup::CanvasSlotFacts;
use super::canvas_types::{canvas_unavailable, CanvasRetained};
use super::*;

fn stopping() -> ServiceError {
    ServiceError::new(
        "harness_stopping",
        "The coding agent is still stopping. Try again shortly.",
        true,
    )
}

fn close_in_progress() -> ServiceError {
    ServiceError::new(
        "canvas_close_in_progress",
        "The coding agent is already being stopped. Try again shortly.",
        true,
    )
}

/// Best effort: ask the captured epoch to abandon its turn before the close request.
pub(crate) async fn interrupt_canvas_session(
    runtime: &Arc<HarnessHostRuntime>,
    retained: &CanvasRetained,
) {
    let Some(weak) = runtime
        .retained_canvas_binding(retained)
        .and_then(|binding| binding.bridge)
    else {
        return;
    };
    let Ok(bridge) = runtime.running_bridge_exact(&retained.user_id, &weak) else {
        return;
    };
    let _ = bridge
        .request(HarnessRequest::SessionInterruptRequest(
            SessionInterruptRequest {
                op: "session.interrupt".into(),
                session_id: retained.session_id.clone(),
            },
        ))
        .await;
}

pub async fn close_canvas_session(
    runtime: Arc<HarnessHostRuntime>,
    authenticated_user: &str,
    retained: &CanvasRetained,
) -> Result<(), ServiceError> {
    close_canvas_session_bounded(
        runtime,
        authenticated_user,
        retained,
        deadlines::HARNESS_START_WAIT_BOUND,
    )
    .await
}

/// Close the exact retained slot. The grant is revoked on EVERY attempt, before any wait.
pub(crate) async fn close_canvas_session_bounded(
    runtime: Arc<HarnessHostRuntime>,
    authenticated_user: &str,
    retained: &CanvasRetained,
    disconnect_bound: Duration,
) -> Result<(), ServiceError> {
    let id = retained.session_id.as_str();
    let known = runtime.retained_canvas_binding(retained).is_some();
    if retained.user_id != authenticated_user || !known {
        return Err(canvas_unavailable());
    }
    let _ = runtime.invalidate_canvas_slot(id);
    runtime.canvas_mcp.revoke_session(id);
    // Re-read AFTER the flip: from here no commit can add a bridge to this slot.
    let Some(binding) = runtime.retained_canvas_binding(retained) else {
        return Ok(());
    };
    let ledger = binding.cleanup.clone();
    let Some(_claim) = ledger.try_claim_close() else {
        return Err(close_in_progress());
    };
    let facts = CanvasSlotFacts::of(id, &binding);
    let Some(weak) = binding.bridge.clone() else {
        return match runtime.remove_never_enqueued(id, &ledger) {
            Some(removed) => {
                runtime.publish_canvas_retired(&removed);
                Ok(())
            }
            None => Err(retain(&runtime, &facts, canvas_unavailable())),
        };
    };
    if let Ok(bridge) = runtime.running_bridge_exact(authenticated_user, &weak) {
        interrupt_canvas_session(&runtime, retained).await;
        let outcome = bridge
            .request(HarnessRequest::SessionCloseRequest(SessionCloseRequest {
                op: "session.close".into(),
                session_id: id.to_owned(),
            }))
            .await
            .map_err(service_error);
        return match outcome {
            Ok(HarnessResponse::AcknowledgedResult(_)) => {
                reclaim(&runtime, id, &ledger);
                Ok(())
            }
            Ok(_) => Err(retain(&runtime, &facts, unexpected_response())),
            Err(error) => Err(retain(&runtime, &facts, error)),
        };
    }
    // Vacant, Starting, another Running bridge, terminal or dropped: none of those is proof.
    let Some(stop) = binding.stop.clone() else {
        return Err(retain(&runtime, &facts, stopping()));
    };
    let proof = tokio::task::spawn_blocking(move || stop.wait_acknowledged(disconnect_bound))
        .await
        .map_err(|_| ServiceError::internal())?;
    match proof {
        StopProof::Acknowledged => {
            reclaim(&runtime, id, &ledger);
            Ok(())
        }
        StopProof::Pending(_) => Err(retain(&runtime, &facts, stopping())),
    }
}

/// Remove the slot only if it is still the claimed one, then publish `retired` once.
fn reclaim(runtime: &Arc<HarnessHostRuntime>, id: &str, ledger: &Arc<CleanupLedger>) {
    if let Some(facts) = runtime.reclaim_canvas_slot(id, ledger) {
        runtime.unwatch_scoped_session(id);
        runtime.forget_session(id);
        runtime.publish_canvas_retired(&facts);
    }
}

/// An unresolved close: the slot stays `Closing` with its witness and ledger; `pending` once.
fn retain(
    runtime: &Arc<HarnessHostRuntime>,
    facts: &CanvasSlotFacts,
    error: ServiceError,
) -> ServiceError {
    runtime.publish_canvas_pending(facts);
    error
}
