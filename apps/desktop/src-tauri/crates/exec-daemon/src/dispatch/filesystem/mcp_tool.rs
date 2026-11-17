//! Effect-time authority for the exact call retained by the authenticated native provider.
use crate::dispatch::{support::decode, RequestContext};
use crate::services::Services;
use exec_domain::auth_session::{AccountLease, AuthSessionPort};
use exec_domain::reliability::ServiceError;
use serde::Deserialize;
use serde_json::Value;

pub(super) mod personal_browser;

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
        exec_mcp_hub::Principal::Terminal(scope) => Some(scope.expires_at_ms),
        exec_mcp_hub::Principal::ExternalClient(scope) => Some(scope.expires_at_ms),
        exec_mcp_hub::Principal::Conversation(scope) => services
            .store
            .conversation_external_session(&crate::mcp::stored_scope(scope), services.now_ms())
            .map_err(|_| refused())?
            .map(|session| session.expires_at_ms),
        _ => None,
    };
    // Safe identifiers only, derived from the verified conversation and native ledgers.
    let personal_owner = personal_owner_of(&record.principal, |scope| {
        services.swarm.personal_owner(
            &scope.user_id,
            &scope.thread_id,
            &scope.conversation_id,
            scope.run_id.as_deref(),
        )
    });
    Ok(serde_json::json!({"expires_at_ms":expires_at_ms,"personal_owner":personal_owner}))
}
/// Only a verified conversation can be Personal work. A project chat, legacy Task, Canvas turn,
/// external MCP client or local user never reaches the ledger lookup and has no owner.
pub(super) fn personal_owner_of(
    principal: &exec_mcp_hub::Principal,
    lookup: impl FnOnce(
        &exec_mcp_hub::ConversationScope,
    ) -> Option<exec_domain::orchestration::service::PersonalOwner>,
) -> Option<exec_domain::orchestration::service::PersonalOwner> {
    match principal {
        exec_mcp_hub::Principal::Conversation(scope) => lookup(scope),
        _ => None,
    }
}

fn refused() -> ServiceError {
    ServiceError::new("not_allowed", "This session's access is not valid.", false)
}

#[cfg(test)]
mod tests {
    use super::personal_owner_of;
    use exec_mcp_hub::{CanvasScope, ConversationScope, OrchestrationAccess, Principal};

    fn conversation() -> Principal {
        Principal::Conversation(ConversationScope {
            user_id: "u".into(),
            thread_id: "t".into(),
            conversation_id: "c".into(),
            run_id: None,
            orchestration: OrchestrationAccess::Member,
            capability_id: "cap".into(),
        })
    }

    #[test]
    fn only_a_conversation_principal_reaches_the_personal_lookup() {
        let never =
            |_: &ConversationScope| -> Option<_> { panic!("must not look up Personal work") };
        assert!(personal_owner_of(&Principal::LocalUser, never).is_none());
        let canvas = Principal::Canvas(CanvasScope {
            user_id: "u".into(),
            account_epoch: 1,
            thread_id: "t".into(),
            project_id: "p".into(),
            run_id: "r".into(),
            harness_session_id: "s".into(),
            capability_id: "cap".into(),
        });
        assert!(personal_owner_of(&canvas, never).is_none());
        // A conversation the ledger does not call Personal (project or legacy Task) stays ownerless.
        assert!(personal_owner_of(&conversation(), |_| None).is_none());
    }
}
