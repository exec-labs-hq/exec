//! Actual native work ownership is separate from live call authorization.
use crate::{
    dispatch::{support::decode, RequestContext},
    services::Services,
};
use exec_domain::{auth_session::AuthSessionPort, reliability::ServiceError};
use serde::Deserialize;
use serde_json::{json, Value};

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct Retain {
    call_id: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct Finish {
    receipt_id: String,
}

pub(super) fn retain(
    services: &Services,
    ctx: &RequestContext,
    payload: Value,
) -> Result<Value, ServiceError> {
    super::studio::require_native(services, ctx)?;
    let args: Retain = decode(payload)?;
    let call = services
        .app_tools
        .trusted_call(&ctx.subscriber_id, &args.call_id)
        .ok_or_else(refused)?;
    let context = call.context.ok_or_else(refused)?;
    if context.account.user_id != ctx.principal.user_id
        || !services.mcp.authorizes_tool(&call.principal, &call.tool)
    {
        return Err(refused());
    }
    let lease = services
        .accounts
        .require(&ctx.principal.user_id)
        .map_err(|_| refused())?;
    if lease.epoch != context.account.epoch {
        return Err(refused());
    }
    let session_id = match &call.principal {
        exec_mcp_hub::Principal::ExternalClient(scope) => Some(scope.session_id.clone()),
        exec_mcp_hub::Principal::Conversation(scope) => services
            .store
            .conversation_external_session(&crate::mcp::stored_scope(scope), services.now_ms())
            .map_err(|_| refused())?
            .map(|session| session.session_id),
        _ => None,
    };
    let receipt_id = session_id
        .map(|session| {
            services.store.retain_external_mcp_work(
                &session,
                &ctx.subscriber_id,
                &lease.user_id,
                lease.epoch,
                services.now_ms(),
            )
        })
        .transpose()
        .map_err(|_| refused())?;
    Ok(json!({"receipt_id":receipt_id}))
}

pub(super) fn finish(
    services: &Services,
    ctx: &RequestContext,
    payload: Value,
) -> Result<Value, ServiceError> {
    // Completion is cleanup, so a revoked grant is not needed. The original native connection and
    // stored account still have to match the opaque receipt, which never reaches a renderer.
    super::studio::require_native(services, ctx)?;
    finish_native(services, &ctx.subscriber_id, payload)
}

/// This sole cleanup lane proves the original native channel without granting account access.
pub(crate) fn finish_native(
    services: &Services,
    native_connection_id: &str,
    payload: Value,
) -> Result<Value, ServiceError> {
    if !services.session.is_native_connection(native_connection_id) {
        return Err(refused());
    }
    let args: Finish = decode(payload)?;
    services
        .store
        .finish_external_mcp_work_for_native(
            &args.receipt_id,
            native_connection_id,
            services.now_ms(),
        )
        .map_err(|_| refused())?;
    Ok(Value::Null)
}

fn refused() -> ServiceError {
    ServiceError::new("not_allowed", "This session's access is not valid.", false)
}
