//! The verified Task and saved browser addresses behind the Task panel's Browser resources.
//! Wiring: `personal_browser_pages` in `filesystem.rs` (`supports` and `dispatch`) calls `pages`.
use crate::dispatch::{support::decode, RequestContext};
use crate::services::Services;
use exec_domain::{auth_session::AuthSessionPort, reliability::ServiceError};
use serde::Deserialize;
use serde_json::Value;

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct Args {
    thread_id: String,
}

/// Request `{thread_id}`, response `TaskBrowserPages` (camelCase). The account and its lease come
/// from the authenticated native channel, never from the payload. A foreign, deleted or non
/// Personal thread answers `not_found` without saying which.
pub(in crate::dispatch::filesystem) fn pages(
    services: &Services,
    ctx: &RequestContext,
    payload: Value,
) -> Result<Value, ServiceError> {
    super::super::studio::require_native(services, ctx)?;
    let args: Args = decode(payload)?;
    let lease = services
        .accounts
        .require(&ctx.principal.user_id)
        .map_err(|_| not_found())?;
    let pages = services
        .swarm
        .personal_browser_pages(&lease.user_id, &args.thread_id)
        .ok_or_else(not_found)?;
    serde_json::to_value(pages).map_err(|_| ServiceError::internal())
}

fn not_found() -> ServiceError {
    ServiceError::new("not_found", "That Task is not available.", false)
}
