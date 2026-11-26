//! Native-only `authorize_studio_mcp` and `authorize_studio_worktrees` (contracts 12.4).
//! Copies the checks of `studio.rs::authorize` (native session, account lease,
//! canonical registered root) and adds only the retained-call, principal and
//! original-target checks. No payload field is authority: the call id selects a
//! record the hub/AppLink already verified and still retains.
//!
//! Ports (all recorded): `studio.rs` exposes `require_native`/`signed_out`/`workspace_unavailable` as
//! `pub(super)`; `mcp::TrustedToolCall` is re-exported `pub(crate)` and carries the hub-verified `principal`;
//! `Hub::authorizes(&Principal)` (contracts 12.2) repeats the hub's own authority check; `Store::active_repository_worktrees`
//! is root's bounded enumeration. `expires_at_ms` is omitted: it needs no new Services port.
use std::path::Path;

use exec_domain::fs::ensure_registered_path;
use exec_domain::reliability::ServiceError;
use exec_mcp_protocol::canvas::{is_open_tool, ListArgs};
use serde::Deserialize;
use serde_json::{json, Value};

use super::studio::workspace_unavailable;
use crate::dispatch::support::{decode, to_json};
use crate::dispatch::RequestContext;
use crate::services::Services;
use crate::wire::WireToolPrincipal;

#[path = "studio_mcp_drafts.rs"]
mod drafts;
#[path = "studio_mcp_owned.rs"]
mod owned_targets;
use owned_targets::{
    identity, isolated_of, narrowed_thread, original_targets, owned, personal_folder, refused,
    retained,
};

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct McpArgs {
    call_id: String,
    canvas: Option<String>,
    worktree: Option<String>,
    run_id: Option<String>,
    #[serde(default)]
    draft: bool,
}
#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct WorktreesArgs {
    call_id: String,
}

pub(super) fn authorize_mcp(
    services: &Services,
    ctx: &RequestContext,
    payload: Value,
) -> Result<Value, ServiceError> {
    let args: McpArgs = decode(payload)?;
    if [
        Some(&args.call_id),
        args.canvas.as_ref(),
        args.run_id.as_ref(),
    ]
    .into_iter()
    .flatten()
    .any(|v| !identity(v))
        || args
            .worktree
            .as_ref()
            .is_some_and(|path| path.trim().is_empty() || path.len() > 4096)
    {
        return Err(refused());
    }
    let call = retained(services, ctx, &args.call_id)?;
    let (canvas, created, run) = original_targets(&call.record.arguments);
    // Requested targets must equal the retained original; none may be invented.
    if args.canvas.as_deref() != canvas || args.run_id.as_deref() != run {
        return Err(refused());
    }
    let creates_draft = is_open_tool(&call.record.tool)
        && call
            .record
            .arguments
            .pointer("/create/draft")
            .and_then(Value::as_bool)
            == Some(true);
    if args.draft || creates_draft {
        if creates_draft && (!args.draft || created.is_some() || args.worktree.is_some())
            || !creates_draft && (canvas.is_none() || args.worktree.is_none())
        {
            return Err(refused());
        }
        return drafts::authorize(
            services,
            ctx,
            &args.call_id,
            &call,
            args.worktree.as_deref(),
            run,
        );
    }
    let run_id = match &call.context.principal {
        WireToolPrincipal::Canvas {
            project_id, run_id, ..
        } => {
            // A Canvas principal can never create or name another project or run. Expiry/revocation is enforced
            // by `Hub::authorizes` on every call, so the optional `expires_at_ms` is omitted.
            if created.is_some()
                || canvas.is_some_and(|value| value != project_id)
                || run.is_some_and(|v| v != run_id)
            {
                return Err(refused());
            }
            Some(run_id.clone())
        }
        WireToolPrincipal::Conversation { run_id, .. }
        | WireToolPrincipal::ExternalClient { run_id, .. } => {
            // May claim only its own verified run. A Studio RunBinding is checked natively.
            if run.is_some() && run != run_id.as_deref() {
                return Err(refused());
            }
            run.map(str::to_owned)
        }
        // An unscoped LocalUser cannot claim a caller-named run.
        WireToolPrincipal::LocalUser | WireToolPrincipal::Terminal { .. } if run.is_some() => {
            return Err(refused())
        }
        WireToolPrincipal::LocalUser | WireToolPrincipal::Terminal { .. } => None,
    };
    // The worktree: explicit create target, else the hello workspace, else the
    // discovered one the native side passes back; always an OWNED canonical path.
    // A create that names no target, from a call narrowed to its own active personal chat: the
    // target is that chat's folder, derived from the verified principal and never from a path the
    // agent supplies. Project, external, unnarrowed and archived calls get nothing here.
    let personal_target = if canvas.is_none()
        && created.is_none()
        && args.worktree.is_none()
        && is_open_tool(&call.record.tool)
        && call
            .record
            .arguments
            .get("create")
            .is_some_and(Value::is_object)
    {
        personal_folder(services, &call)?.map(|folder| folder.path.to_string_lossy().into_owned())
    } else {
        None
    };
    let wanted = args
        .worktree
        .clone()
        .or_else(|| created.map(str::to_owned))
        .or_else(|| personal_target.clone());
    if created.is_some() && args.worktree.as_deref() != created {
        return Err(refused());
    }
    // The hello workspace is an untrusted hint; it only applies when no personal target was derived.
    if canvas.is_none()
        && created.is_none()
        && personal_target.is_none()
        && is_open_tool(&call.record.tool)
        && args.worktree.as_deref() != call.context.workspace_path.as_deref()
    {
        return Err(refused());
    }
    let wanted = wanted.ok_or_else(workspace_unavailable)?;
    let mut roots = services
        .store
        .registered_roots(&call.lease.user_id)
        .map_err(|_| ServiceError::internal())?;
    // A personal chat's own folder is never registered; its call may name only that folder.
    if let Some(folder) = personal_folder(services, &call)? {
        roots.push(folder.path.to_string_lossy().into_owned());
    }
    // An isolated worker names its own worktree, which is under the daemon's `.rsi` folder
    // and so is never one of the registered roots.
    let isolated = isolated_of(services, &call)?;
    let wanted = match isolated {
        Some(isolated)
            if Path::new(&wanted).canonicalize().ok().as_deref() == Some(&isolated.path) =>
        {
            isolated.path
        }
        _ => ensure_registered_path(Path::new(&wanted), &roots)
            .map_err(|_| workspace_unavailable())?,
    };
    let target = owned(services, &call, narrowed_thread(&call.context.principal))?
        .into_iter()
        .find(|entry| entry.path == wanted)
        .ok_or_else(workspace_unavailable)?;
    // Repeat every boundary after the filesystem work; a revoked/ended call stops here.
    let again = retained(services, ctx, &args.call_id)?;
    if again.record.session_revision != call.record.session_revision || again.lease != call.lease {
        return Err(refused());
    }
    let actor = match &run_id {
        Some(run) => format!("agent:{run}"),
        None => format!("agent:mcp:{}", call.record.session),
    };
    let mut response = json!({
        "thread_id": target.thread_id, "worktree_path": target.path, "roots": target.roots,
        "actor": actor, "account_epoch": call.lease.epoch,
    });
    if let Some(run) = run_id {
        response["run_id"] = Value::String(run);
    }
    to_json(&response)
}

pub(super) fn authorize_worktrees(
    services: &Services,
    ctx: &RequestContext,
    payload: Value,
) -> Result<Value, ServiceError> {
    let args: WorktreesArgs = decode(payload)?;
    let call = retained(services, ctx, &args.call_id)?;
    let is_list = call.record.tool == "canvas_list";
    if is_list
        && call
            .record
            .arguments
            .as_object()
            .and_then(ListArgs::parse)
            .is_none()
    {
        return Err(refused());
    }
    let (canvas, created, _) = original_targets(&call.record.arguments);
    let allow_drafts = drafts::allowed(services, &call, false);
    let targeted = canvas.is_some() || created.is_some() || is_open_tool(&call.record.tool);
    let discovery_policy = if matches!(
        call.record.tool.as_str(),
        "canvas_tools" | "canvas_tool_schema"
    ) {
        let permits = |tool, args| {
            services
                .mcp
                .permits_canvas_extension(&call.record.principal, tool, &args)
        };
        json!({
            "reads": permits("canvas_call", json!({"name":"read_drawing"})),
            "writes": permits("canvas_apply", json!({"name":"edit_drawing"})),
            "history": permits("canvas_apply", json!({"name":"drawing_history"})),
        })
    } else {
        Value::Null
    };
    let discovery_free = matches!(
        call.record.tool.as_str(),
        "canvas_models" | "canvas_tools" | "canvas_tool_schema"
    ) && canvas.is_none();
    if discovery_free {
        // Targetless model discovery: no root lookup and no filesystem scan.
        return to_json(
            &json!({"worktrees": [], "account_epoch": call.lease.epoch, "drawing":discovery_policy}),
        );
    }
    if !(is_list || targeted) {
        return Err(refused());
    }
    if let (Some(canvas), WireToolPrincipal::Canvas { project_id, .. }) =
        (canvas, &call.context.principal)
    {
        if canvas != project_id {
            return Err(refused()); // before any store query
        }
    }
    let worktrees: Vec<Value> = owned(services, &call, narrowed_thread(&call.context.principal))?
        .into_iter()
        .map(|entry| json!({"thread_id": entry.thread_id, "worktree_path": entry.path, "roots": entry.roots}))
        .collect();
    let again = retained(services, ctx, &args.call_id)?;
    if again.record.session_revision != call.record.session_revision || again.lease != call.lease {
        return Err(refused());
    }
    to_json(
        &json!({"worktrees": worktrees, "account_epoch": call.lease.epoch, "allow_drafts": allow_drafts, "drawing":discovery_policy}),
    )
}
