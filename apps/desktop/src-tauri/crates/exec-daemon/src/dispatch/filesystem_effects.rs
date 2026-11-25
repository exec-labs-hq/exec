//! Filesystem commands whose final effect belongs to the native shell.
//!
//! The daemon still resolves the owned workspace entry before asking the shell
//! to use a macOS-only capability. This preserves the same path boundary as
//! the former in-process command without giving the desktop a Store back.
//! Opening and revealing follow the same shape: the daemon authorizes the path
//! and the shell performs the macOS-only action.

use std::path::Path;

use exec_domain::fs::{
    refuse_managed_resource, workspace_entry_path, workspace_file_entry, workspace_worktree,
};
use exec_domain::reliability::ServiceError;
use serde::Deserialize;

use super::filesystem::registered_path;
use super::support::{decode, to_json, unsupported};
use crate::dispatch::RequestContext;
use crate::services::Services;
use crate::wire::{WireShellEffect, WireShellEffectResult};

pub(super) fn supports(name: &str) -> bool {
    matches!(
        name,
        "copy_workspace_entry"
            | "trash_workspace_entry"
            | "reveal_workspace_entry"
            | "reveal_path"
            | "open_path_external"
    )
}

pub(super) fn dispatch(
    services: &Services,
    context: &RequestContext,
    name: &str,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    if matches!(name, "reveal_path" | "open_path_external") {
        return open_registered_path(services, context, name, payload);
    }
    let args: WorkspaceEntryArgs = decode(payload)?;
    let worktree =
        workspace_worktree(&services.store, &context.principal.user_id, &args.thread_id)?;
    let source = workspace_entry_path(&worktree, Path::new(&args.path))?;
    if name == "trash_workspace_entry" {
        refuse_managed_resource(&worktree, &source)?;
    }
    let entry = workspace_file_entry(&source)?;
    let effect = match name {
        "copy_workspace_entry" => WireShellEffect::CopyWorkspaceEntry {
            path: source.to_string_lossy().into_owned(),
            is_directory: entry.kind == exec_domain::fs::FileEntryKind::Folder,
        },
        "trash_workspace_entry" => WireShellEffect::TrashWorkspaceEntry {
            path: source.to_string_lossy().into_owned(),
            is_directory: entry.kind == exec_domain::fs::FileEntryKind::Folder,
        },
        "reveal_workspace_entry" => WireShellEffect::RevealLocalPath {
            path: source.to_string_lossy().into_owned(),
        },
        other => return Err(unsupported(other)),
    };
    let result = services
        .runtime
        .block_on(services.session.shell_effect(effect))?;
    match (name, result) {
        (_, WireShellEffectResult::Completed) => to_json(&()),
        ("copy_workspace_entry", WireShellEffectResult::Unavailable) => Err(ServiceError::new(
            "unavailable",
            "Copying files is not available on this device.",
            false,
        )),
        ("trash_workspace_entry", WireShellEffectResult::Unavailable) => Err(ServiceError::new(
            "unavailable",
            "Moving files to Trash is not available on this device.",
            false,
        )),
        ("reveal_workspace_entry", _) => Err(ServiceError::new(
            "unavailable",
            "The item could not be shown in Finder.",
            true,
        )),
        ("copy_workspace_entry", _) => Err(ServiceError::new(
            "io_failed",
            "The item could not be copied.",
            true,
        )),
        ("trash_workspace_entry", _) => Err(ServiceError::new(
            "io_failed",
            "The item could not be moved to Trash.",
            true,
        )),
        (_, _) => Err(unsupported(name)),
    }
}

fn open_registered_path(
    services: &Services,
    context: &RequestContext,
    name: &str,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    let args: PathArgs = decode(payload)?;
    let path = registered_path(services, &context.principal.user_id, &args.path)?
        .to_string_lossy()
        .into_owned();
    let effect = if name == "reveal_path" {
        WireShellEffect::RevealLocalPath { path }
    } else {
        WireShellEffect::OpenLocalPath { path }
    };
    match services
        .runtime
        .block_on(services.session.shell_effect(effect))?
    {
        WireShellEffectResult::Completed => to_json(&()),
        _ => Err(ServiceError::new(
            "unavailable",
            "The file could not be opened externally.",
            true,
        )),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct PathArgs {
    path: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct WorkspaceEntryArgs {
    thread_id: String,
    path: String,
}

#[cfg(test)]
#[path = "filesystem/managed_resource_tests.rs"]
mod managed_resource_tests;
