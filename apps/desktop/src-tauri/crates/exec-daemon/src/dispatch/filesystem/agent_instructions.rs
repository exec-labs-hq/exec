//! Read and save the agent instructions of a project or the visual style of a saved Studio item.
//!
//! The request names a thread, never a path. A project thread without a scope resolves to its
//! repository worktree; a saved canvas or video scope resolves inside the thread's folder without
//! touching `CLAUDE.md`; bot threads without a Studio scope are refused.

use std::path::Path;

use exec_domain::auth_session::{AccountLease, AuthSessionPort};
use exec_domain::fs::{
    ensure_registered_path, read_agent_instructions_in, save_agent_instructions_in,
    studio_folder_pinned, AgentInstructions, PinnedFolder, SaveInstructionsOptions, StudioSurface,
    MAX_INSTRUCTIONS_BYTES, MAX_STYLE_BYTES,
};
use exec_domain::reliability::ServiceError;
use exec_domain::store::ThreadKind;
use serde::Deserialize;

use super::studio::{require_native, signed_out, workspace_unavailable};
use crate::dispatch::support::{decode, to_json, unsupported};
use crate::dispatch::RequestContext;
use crate::services::Services;

/// One saved canvas or video inside the thread's folder, when the instructions belong to it.
#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct Scope {
    surface: StudioSurface,
    slug: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct ReadArgs {
    thread_id: String,
    #[serde(default)]
    scope: Option<Scope>,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct SaveArgs {
    thread_id: String,
    #[serde(default)]
    scope: Option<Scope>,
    content: String,
    #[serde(default)]
    expected_sha256: Option<String>,
}

pub(super) fn supports(name: &str) -> bool {
    matches!(name, "read_agent_instructions" | "save_agent_instructions")
}

fn target_kind(scope: Option<&Scope>) -> &'static str {
    match scope.map(|s| s.surface) {
        None => "project",
        Some(StudioSurface::Canvas) => "canvas",
        Some(StudioSurface::Editor) => "video",
    }
}

fn local_only() -> ServiceError {
    ServiceError::new(
        "local_only",
        "This operation is only available on this computer.",
        false,
    )
}

fn pinned_folder(
    services: &Services,
    context: &RequestContext,
    thread_id: &str,
    scope: Option<&Scope>,
    for_save: bool,
) -> Result<(PinnedFolder, AccountLease), ServiceError> {
    if scope.is_some() {
        if services.headless_runner {
            return Err(local_only());
        }
        require_native(services, context)?;
    }
    let lease = services
        .accounts
        .require(&context.principal.user_id)
        .map_err(|_| signed_out())?;
    let thread = services
        .store
        .thread(&lease.user_id, thread_id)
        .map_err(|_| ServiceError::internal())?
        .ok_or_else(workspace_unavailable)?;
    let pinned = match (thread.kind, scope) {
        (ThreadKind::Task, None) => return Err(workspace_unavailable()),
        (ThreadKind::Task, Some(scope)) => {
            let (personal, read_only) =
                super::studio_personal::readable(services, &lease.user_id, thread_id)?
                    .ok_or_else(workspace_unavailable)?;
            if for_save && read_only {
                return Err(ServiceError::new(
                    "read_only",
                    "This bot is archived. Restore it before editing.",
                    false,
                ));
            }
            studio_folder_pinned(&personal.path, scope.surface, &scope.slug)?
        }
        (ThreadKind::Repository, scope) => {
            let roots = services
                .store
                .registered_roots(&lease.user_id)
                .map_err(|_| ServiceError::internal())?;
            let base = ensure_registered_path(Path::new(&thread.worktree_path), &roots)
                .map_err(|_| workspace_unavailable())?;
            match scope {
                Some(scope) => studio_folder_pinned(&base, scope.surface, &scope.slug)?,
                None => PinnedFolder::open(&base)?,
            }
        }
    };
    Ok((pinned, lease))
}

fn read(
    services: &Services,
    context: &RequestContext,
    args: &ReadArgs,
) -> Result<AgentInstructions, ServiceError> {
    let (pinned, lease) = pinned_folder(
        services,
        context,
        &args.thread_id,
        args.scope.as_ref(),
        false,
    )?;
    let instructions = read_agent_instructions_in(&pinned)?;
    services
        .accounts
        .validate(&lease)
        .map_err(|_| signed_out())?;
    Ok(instructions)
}

fn save(
    services: &Services,
    context: &RequestContext,
    args: &SaveArgs,
) -> Result<AgentInstructions, ServiceError> {
    let (pinned, lease) = pinned_folder(
        services,
        context,
        &args.thread_id,
        args.scope.as_ref(),
        true,
    )?;
    let max_bytes = if args.scope.is_some() {
        MAX_STYLE_BYTES
    } else {
        MAX_INSTRUCTIONS_BYTES
    };
    let instructions = save_agent_instructions_in(
        &pinned,
        &args.content,
        SaveInstructionsOptions {
            expected_sha256: args.expected_sha256.as_deref(),
            check_expected_sha256: true,
            write_claude_import: args.scope.is_none(),
            max_bytes,
        },
        &|| services.accounts.validate(&lease).map_err(|_| signed_out()),
    )?;
    services
        .accounts
        .validate(&lease)
        .map_err(|_| signed_out())?;
    Ok(instructions)
}

/// Counts one finished save. A rule that stopped it is `refused`; a disk or app fault is `failed`.
fn record_save(target: &str, result: &Result<AgentInstructions, ServiceError>) {
    let outcome = match result {
        Ok(_) => "saved",
        Err(error) if REFUSALS.contains(&error.code.as_str()) => "refused",
        Err(_) => "failed",
    };
    exec_runtime_metrics::inc(
        exec_runtime_metrics::INSTRUCTIONS_SAVES_TOTAL,
        &[("target", target), ("outcome", outcome)],
    );
}

fn log_if_fault(op: &str, target: &str, result: &Result<AgentInstructions, ServiceError>) {
    if let Err(error) = result {
        if !REFUSALS.contains(&error.code.as_str()) {
            tracing::warn!(
                target: "execd",
                op,
                target_kind = target,
                code = %error.code,
                "agent instructions operation failed"
            );
        }
    }
}

/// The codes a person can act on, as opposed to a fault.
const REFUSALS: [&str; 11] = [
    "instructions_not_editable",
    "exec_scaffold_conflict",
    "invalid_instructions",
    "instructions_too_large",
    "file_too_large",
    "style_unavailable",
    "workspace_unavailable",
    "local_only",
    "read_only",
    "signed_out",
    "conflict",
];

pub(super) fn dispatch(
    services: &Services,
    context: &RequestContext,
    name: &str,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    match name {
        "read_agent_instructions" => {
            let args: ReadArgs = decode(payload)?;
            let target = target_kind(args.scope.as_ref());
            let result = read(services, context, &args);
            log_if_fault(name, target, &result);
            to_json(&result?)
        }
        "save_agent_instructions" => {
            let args: SaveArgs = decode(payload)?;
            let target = target_kind(args.scope.as_ref());
            let result = save(services, context, &args);
            record_save(target, &result);
            log_if_fault(name, target, &result);
            to_json(&result?)
        }
        other => Err(unsupported(other)),
    }
}
