//! Effect-time authority for the exact call retained by the authenticated native provider.
use crate::dispatch::{support::decode, RequestContext};
use crate::services::Services;
use exec_domain::auth_session::{AccountLease, AuthSessionPort};
use exec_domain::reliability::ServiceError;
use serde::Deserialize;
use serde_json::Value;

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct Args {
    call_id: String,
}

pub(super) fn authorize(
    services: &Services,
    ctx: &RequestContext,
    payload: Value,
) -> Result<Value, ServiceError> {
    super::studio::require_native(services, ctx)?;
    let args: Args = decode(payload)?;
    let record = services
        .app_tools
        .trusted_call(&ctx.subscriber_id, &args.call_id)
        .ok_or_else(refused)?;
    let context = record.context.ok_or_else(refused)?;
    if context.account.user_id != ctx.principal.user_id
        || !services
            .mcp
            .authorizes_tool(&record.principal, &record.tool)
    {
        return Err(refused());
    }
    services
        .accounts
        .validate(&AccountLease {
            user_id: context.account.user_id,
            epoch: context.account.epoch,
        })
        .map_err(|_| refused())?;
    let expires_at_ms = match &record.principal {
        exec_mcp_hub::Principal::ExternalClient(scope) => Some(scope.expires_at_ms),
        exec_mcp_hub::Principal::Conversation(scope) => services
            .store
            .conversation_external_session(&crate::mcp::stored_scope(scope), services.now_ms())
            .map_err(|_| refused())?
            .map(|session| session.expires_at_ms),
        _ => None,
    };
    Ok(serde_json::json!({"expires_at_ms":expires_at_ms}))
}
fn refused() -> ServiceError {
    ServiceError::new("not_allowed", "This session's access is not valid.", false)
}
