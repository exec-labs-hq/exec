//! Retained-call and owned-worktree helpers for the native-only Canvas authorization operations.
use std::path::{Path, PathBuf};

use exec_domain::auth_session::{AccountLease, AuthSessionPort};
use exec_domain::fs::ensure_registered_path;
use exec_domain::reliability::ServiceError;
use exec_mcp_protocol::canvas::CANVAS_TOOLS;
use serde_json::Value;

use super::super::isolated::{self, Isolated};
use super::super::studio::{require_native, signed_out};
use super::super::studio_personal::{self, PersonalFolder};
use crate::dispatch::RequestContext;
use crate::mcp::TrustedToolCall;
use crate::services::Services;
use crate::wire::{WireToolContext, WireToolPrincipal};

const MAX_WORKTREES: usize = 200;

pub(super) struct Retained {
    pub(super) record: TrustedToolCall,
    pub(super) context: WireToolContext,
    pub(super) lease: AccountLease,
}
pub(super) struct Owned {
    pub(super) thread_id: String,
    pub(super) path: PathBuf,
    /// Where the tool may read and write: the worktree, and for an isolated one its drafts.
    pub(super) roots: Vec<PathBuf>,
}

pub(super) fn identity(value: &str) -> bool {
    !value.trim().is_empty() && value.len() <= 512
}
pub(super) fn refused() -> ServiceError {
    ServiceError::new("not_allowed", "This session's access is not valid.", false)
}

/// The exact current native connection, a live unexpired retained call, the
/// current account and the hub's own principal recheck. Called twice per operation.
pub(super) fn retained(
    services: &Services,
    ctx: &RequestContext,
    call_id: &str,
) -> Result<Retained, ServiceError> {
    require_native(services, ctx)?;
    if !identity(call_id) {
        return Err(refused());
    }
    // Local connections use subscriber_id == connection_id (transport/local.rs), the
    // key AppTools registered with `attach`; a remote or delegated id cannot match.
    let record = services
        .app_tools
        .trusted_call(&ctx.subscriber_id, call_id)
        .ok_or_else(refused)?;
    let context = record.context.clone().ok_or_else(refused)?;
    if !CANVAS_TOOLS.contains(&record.tool.as_str())
        || context.account.user_id != ctx.principal.user_id
    {
        return Err(refused());
    }
    let lease = AccountLease {
        user_id: context.account.user_id.clone(),
        epoch: context.account.epoch,
    };
    services
        .accounts
        .validate(&lease)
        .map_err(|_| signed_out())?;
    if !services
        .mcp
        .authorizes_tool(&record.principal, &record.tool)
        || !services.mcp.permits_canvas_extension(
            &record.principal,
            &record.tool,
            &record.arguments,
        )
    {
        return Err(refused());
    }
    // Starting admits initialize and tool registration only. Every native Canvas effect needs the exact
    // Ready slot whose first native send was dispatched (contracts 12.4.2).
    if let exec_mcp_hub::Principal::Canvas(scope) = &record.principal {
        if !services.canvas_grants.effect_ready(scope) {
            return Err(refused());
        }
    }
    Ok(Retained {
        record,
        context,
        lease,
    })
}

/// Original strict targets of the retained call: (canvas, create.worktree, run_id).
fn text(value: Option<&Value>) -> Option<&str> {
    value.and_then(Value::as_str)
}

pub(super) fn original_targets(arguments: &Value) -> (Option<&str>, Option<&str>, Option<&str>) {
    (
        text(arguments.get("canvas")),
        text(
            arguments
                .get("create")
                .and_then(|create| create.get("worktree")),
        ),
        text(arguments.get("run_id")),
    )
}

pub(super) fn owned(
    services: &Services,
    call: &Retained,
    only_thread: Option<&str>,
) -> Result<Vec<Owned>, ServiceError> {
    // A worker racing in an isolated worktree owns that one and nothing else, so it
    // can never name the chat's worktree and write into it.
    if let Some(isolated) = isolated_of(services, call)? {
        return Ok(vec![Owned {
            thread_id: isolated.thread_id,
            path: isolated.path,
            roots: isolated.roots,
        }]);
    }
    let user = &call.lease.user_id;
    let threads = match only_thread {
        Some(thread) => services
            .store
            .active_repository_thread(user, thread)
            .map_err(|_| ServiceError::internal())?
            .into_iter()
            .collect::<Vec<_>>(),
        None => services
            .store
            .active_repository_worktrees(user)
            .map_err(|_| ServiceError::internal())?,
    };
    let roots = services
        .store
        .registered_roots(user)
        .map_err(|_| ServiceError::internal())?;
    let granted_checkout = match &call.context.principal {
        WireToolPrincipal::ExternalClient { workspace_path, .. }
        | WireToolPrincipal::Terminal { workspace_path, .. } => Some(Path::new(workspace_path)),
        _ => None,
    };
    let mut owned: Vec<Owned> = threads
        .into_iter()
        .take(MAX_WORKTREES)
        .filter_map(|thread| {
            let path = ensure_registered_path(Path::new(&thread.worktree_path), &roots).ok()?;
            (path.is_dir() && granted_checkout.is_none_or(|granted| path == granted)).then_some(
                Owned {
                    thread_id: thread.id,
                    roots: vec![path.clone()],
                    path,
                },
            )
        })
        .collect();
    if let Some(folder) = personal_folder(services, call)? {
        owned.push(Owned {
            thread_id: folder.thread_id,
            roots: vec![folder.path.clone()],
            path: folder.path,
        });
    }
    Ok(owned)
}

/// The retained call's own active personal chat folder. Only a call whose verified principal is
/// narrowed to one thread qualifies, never the unnarrowed enumeration or an external client.
pub(super) fn personal_folder(
    services: &Services,
    call: &Retained,
) -> Result<Option<PersonalFolder>, ServiceError> {
    if matches!(
        call.context.principal,
        WireToolPrincipal::ExternalClient { .. } | WireToolPrincipal::Terminal { .. }
    ) {
        return Ok(None);
    }
    match narrowed_thread(&call.context.principal) {
        Some(thread) => studio_personal::active(services, &call.lease.user_id, thread),
        None => Ok(None),
    }
}

/// The isolated worktree the retained call's own conversation works in, if it works in one.
pub(super) fn isolated_of(
    services: &Services,
    call: &Retained,
) -> Result<Option<Isolated>, ServiceError> {
    match &call.context.principal {
        WireToolPrincipal::Conversation {
            thread_id,
            conversation_id,
            ..
        } => Ok(
            isolated::resolve(services, &call.lease.user_id, conversation_id)?
                .filter(|isolated| &isolated.thread_id == thread_id),
        ),
        _ => Ok(None),
    }
}

pub(super) fn narrowed_thread(principal: &WireToolPrincipal) -> Option<&str> {
    match principal {
        WireToolPrincipal::LocalUser => None,
        WireToolPrincipal::Conversation { thread_id, .. }
        | WireToolPrincipal::Canvas { thread_id, .. }
        | WireToolPrincipal::Terminal { thread_id, .. }
        | WireToolPrincipal::ExternalClient { thread_id, .. } => Some(thread_id),
    }
}
