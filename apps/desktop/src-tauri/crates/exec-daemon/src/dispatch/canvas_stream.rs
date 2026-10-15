//! Native-only Canvas stream operations (contracts 12.4.1 and 12.4.2).
//!
//! `studio_canvas_harness_{create,send,respond,close}` are NOT in `harness_stream::supports`, so the
//! shell never forwards them generically. Every one needs the exact native shell connection. The
//! DTOs deny unknown keys, so no renderer-style field (worktree, user, actor, token) is accepted.

use std::sync::Arc;
use std::time::Duration;

use exec_domain::auth_session::AuthSessionPort;
use exec_domain::harness_host::runtime::operations::canvas::{
    studio_canvas_harness_close, studio_canvas_harness_create, studio_canvas_harness_respond,
    studio_canvas_harness_send, CanvasCall, StudioCanvasHarnessClose, StudioCanvasHarnessCreate,
    StudioCanvasHarnessRespond, StudioCanvasHarnessSend,
};
use exec_domain::harness_host::runtime::{CanvasEffectGate, CanvasStartControl};
use exec_domain::reliability::ServiceError;
use exec_domain::{SubscriberId, VerifiedPrincipal};

use super::support::{decode, to_json, unsupported};
use super::RequestContext;
use crate::capabilities::SessionAuthority;
use crate::services::Services;

pub(crate) fn supports(name: &str) -> bool {
    matches!(
        name,
        "studio_canvas_harness_create"
            | "studio_canvas_harness_send"
            | "studio_canvas_harness_respond"
            | "studio_canvas_harness_close"
    )
}

fn signed_out() -> ServiceError {
    ServiceError::new("signed_out", "Sign in to continue.", false)
}

/// Only the bound native shell channel of this user. Subscriber ids are transport-generated.
fn native_connection(
    session: &SessionAuthority,
    subscriber_id: &str,
    principal: &VerifiedPrincipal,
    delegated: bool,
) -> Result<(), ServiceError> {
    if delegated || session.principal_for(subscriber_id).as_ref() != Some(principal) {
        return Err(signed_out());
    }
    Ok(())
}

pub(crate) fn dispatch_canvas_stream(
    services: &Services,
    context: &RequestContext,
    name: &str,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    native_connection(
        &services.session,
        &context.subscriber_id,
        &context.principal,
        context.delegated_actor.is_some(),
    )?;
    let runtime = services.harness.clone();
    let user = context.principal.user_id.as_str();
    match name {
        "studio_canvas_harness_create" => {
            let args: StudioCanvasHarnessCreate = decode(payload)?;
            args.validate()?;
            let lease = services.accounts.require(user).map_err(|_| signed_out())?;
            if lease.epoch != args.account_epoch {
                return Err(signed_out());
            }
            // An absent control is a refusal, never a default.
            let control = context
                .control
                .as_ref()
                .ok_or_else(ServiceError::internal)?;
            let deadline = control.received_at + Duration::from_millis(u64::from(args.budget_ms));
            let gate: CanvasEffectGate = {
                let session = services.session.clone();
                let accounts = services.accounts.clone();
                let subscriber_id = context.subscriber_id.clone();
                let principal = context.principal.clone();
                let lease = lease.clone();
                Arc::new(move || {
                    native_connection(&session, &subscriber_id, &principal, false)?;
                    accounts.validate(&lease).map_err(|_| signed_out())
                })
            };
            let call = CanvasCall {
                account: lease,
                subscriber: SubscriberId::from_authorized_host_id(context.subscriber_id.clone()),
                control: CanvasStartControl::shared(control.cancelled.clone(), deadline),
                gate,
            };
            to_json(
                &services
                    .runtime
                    .block_on(studio_canvas_harness_create(runtime, call, args))?,
            )
        }
        "studio_canvas_harness_send" => {
            let args: StudioCanvasHarnessSend = decode(payload)?;
            args.validate()?;
            let lease = services.accounts.require(user).map_err(|_| signed_out())?;
            if lease.epoch != args.account_epoch {
                return Err(signed_out());
            }
            to_json(
                &services
                    .runtime
                    .block_on(studio_canvas_harness_send(runtime, lease, args))?,
            )
        }
        "studio_canvas_harness_respond" => {
            let args: StudioCanvasHarnessRespond = decode(payload)?;
            args.validate()?;
            let lease = services.accounts.require(user).map_err(|_| signed_out())?;
            if lease.epoch != args.account_epoch {
                return Err(signed_out());
            }
            to_json(
                &services
                    .runtime
                    .block_on(studio_canvas_harness_respond(runtime, lease, args))?,
            )
        }
        "studio_canvas_harness_close" => {
            // Cleanup is not a live effect: the USER is authenticated, the epoch is deliberately not
            // compared; the domain matches the binding's CAPTURED epoch from the DTO.
            let args: StudioCanvasHarnessClose = decode(payload)?;
            args.validate()?;
            let lease = services.accounts.require(user).map_err(|_| signed_out())?;
            to_json(&services.runtime.block_on(studio_canvas_harness_close(
                runtime,
                lease.user_id,
                args,
            ))?)
        }
        other => Err(unsupported(other)),
    }
}

#[cfg(test)]
#[path = "canvas_stream_tests.rs"]
mod tests;
