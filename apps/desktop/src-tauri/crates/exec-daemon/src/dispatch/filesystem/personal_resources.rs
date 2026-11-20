//! List, open and save for a personal chat's resources (`personal_resource_*`).
//!
//! The request names the chat's Task thread and an opaque resource id, never a path or a root.
//! Native re-derives the target under the owned folder on every call, and the account lease is
//! checked before the work and again before the answer leaves.

use exec_domain::auth_session::AuthSessionPort;
use exec_domain::reliability::ServiceError;
use exec_domain::tasks::{
    PersonalClaim, PersonalSaveExpectation, PersonalTarget, PERSONAL_RESOURCE_PAGE,
};
use serde::Deserialize;

use super::studio::{require_native, signed_out};
use crate::dispatch::support::{decode, to_json};
use crate::dispatch::RequestContext;
use crate::services::Services;

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct ListArgs {
    thread_id: String,
    #[serde(default)]
    cursor: Option<String>,
    #[serde(default)]
    limit: Option<usize>,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct CreateMarkdownArgs {
    thread_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct OpenArgs {
    thread_id: String,
    resource_id: String,
    #[serde(default)]
    claim: Option<PersonalClaim>,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct SaveArgs {
    thread_id: String,
    resource_id: String,
    #[serde(default)]
    claim: Option<PersonalClaim>,
    content: String,
    expected_modified_at: u64,
    /// Required: the SHA-256 the person opened. A missing proof is an invalid request.
    expected_sha256: String,
}

pub(super) fn supports(name: &str) -> bool {
    matches!(
        name,
        "personal_resource_list"
            | "personal_resource_open"
            | "personal_resource_save"
            | "personal_resource_create_markdown"
    )
}

pub(super) fn dispatch(
    services: &Services,
    context: &RequestContext,
    name: &str,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    let lease = services
        .accounts
        .require(&context.principal.user_id)
        .map_err(|_| signed_out())?;
    let user = lease.user_id.as_str();
    let now_ms = services.now_ms();
    let answer = match name {
        "personal_resource_list" => {
            let args: ListArgs = decode(payload)?;
            to_json(&services.tasks.list_personal_resources(
                &services.store,
                user,
                &args.thread_id,
                now_ms,
                args.cursor.as_deref(),
                args.limit.unwrap_or(PERSONAL_RESOURCE_PAGE),
            )?)?
        }
        "personal_resource_open" => {
            let args: OpenArgs = decode(payload)?;
            let target = PersonalTarget {
                user,
                thread: &args.thread_id,
                resource_id: &args.resource_id,
                claim: args.claim.as_ref(),
                now_ms,
            };
            to_json(
                &services
                    .tasks
                    .open_personal_resource(&services.store, &target)?,
            )?
        }
        "personal_resource_create_markdown" => {
            let args: CreateMarkdownArgs = decode(payload)?;
            require_native(services, context)?;
            let check = || {
                require_native(services, context)?;
                services.accounts.validate(&lease).map_err(|_| signed_out())
            };
            to_json(&services.tasks.create_personal_markdown(
                &services.store,
                user,
                &args.thread_id,
                check,
            )?)?
        }
        "personal_resource_save" => {
            let args: SaveArgs = decode(payload)?;
            let target = PersonalTarget {
                user,
                thread: &args.thread_id,
                resource_id: &args.resource_id,
                claim: args.claim.as_ref(),
                now_ms,
            };
            // The account is checked again right before the replacing write, not only after it.
            let before_write = || services.accounts.validate(&lease).map_err(|_| signed_out());
            to_json(&services.tasks.save_personal_resource(
                &services.store,
                &target,
                &args.content,
                PersonalSaveExpectation {
                    modified_at: args.expected_modified_at,
                    sha256: &args.expected_sha256,
                },
                &before_write,
            )?)?
        }
        other => return Err(crate::dispatch::support::unsupported(other)),
    };
    // A sign-out or account switch while the work ran must not deliver (or keep) its result.
    services
        .accounts
        .validate(&lease)
        .map_err(|_| signed_out())?;
    Ok(answer)
}
