//! Filesystem operations constrained to registered repositories and worktrees.
//!
//! Native picker, clipboard, and Trash effects are intentionally handled by a
//! separate reverse capability. Everything here is portable domain work and is
//! owned by execd with the exact validation and error copy used by the desktop.

use std::path::Path;

use exec_domain::fs::{
    create_markdown_file_in_worktree, create_workspace_entry_in_directory, ensure_registered_path,
    inspect_file, markdown_worktree, read_file_contents, read_file_range_contents,
    read_registered_directory, refuse_managed_resource, rename_markdown_file_in_thread,
    rename_workspace_entry_in_place, restore_markdown_file_in_worktree, save_file_atomically,
    search_large_file_contents, workspace_directory_path, workspace_entry_path,
    workspace_file_link_entry, workspace_worktree, FileEntryKind, EDITABLE_LIMIT,
};
use exec_domain::reliability::ServiceError;
use serde::Deserialize;

use super::support::{decode, to_json};
use crate::dispatch::RequestContext;
use crate::services::Services;

mod agent_instructions;
mod isolated;
mod library;
mod library_preview;
mod mcp_tool;
mod mcp_work;
mod personal_resources;
mod studio;
mod studio_mcp;
mod studio_personal;
pub(crate) use mcp_work::finish_native as finish_native_mcp_work;

pub(super) fn supports(name: &str) -> bool {
    matches!(
        name,
        "get_file_metadata"
            | "library_list_files"
            | "library_list_generations"
            | "read_file"
            | "read_file_range"
            | "search_large_file"
            | "write_file"
            | "read_dir"
            | "resolve_workspace_file_link"
            | "authorize_document_path"
            | "authorize_studio_worktree"
            | "retain_mcp_work"
            | "finish_mcp_work"
            | "authorize_mcp_tool"
            | "personal_browser_pages"
            | "authorize_studio_mcp"
            | "authorize_studio_worktrees"
            | "create_workspace_entry"
            | "rename_workspace_entry"
            | "create_markdown_file"
            | "rename_markdown_file"
            | "restore_markdown_file"
    ) || personal_resources::supports(name)
        || agent_instructions::supports(name)
}

pub(super) fn dispatch(
    services: &Services,
    context: &RequestContext,
    name: &str,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    let principal = &context.principal;
    let user_id = &principal.user_id;
    match name {
        "library_list_files" => library::list(services, context, payload),
        "library_list_generations" => library::generations(services, context, payload),
        "authorize_studio_worktree" => studio::authorize(services, context, payload),
        "retain_mcp_work" => mcp_work::retain(services, context, payload),
        "finish_mcp_work" => mcp_work::finish(services, context, payload),
        "authorize_mcp_tool" => mcp_tool::authorize(services, context, payload),
        "personal_browser_pages" => mcp_tool::personal_browser::pages(services, context, payload),
        "authorize_studio_mcp" => studio_mcp::authorize_mcp(services, context, payload),
        "authorize_studio_worktrees" => studio_mcp::authorize_worktrees(services, context, payload),
        "get_file_metadata" => {
            let args: PathArgs = decode(payload)?;
            let path = registered_path(services, user_id, &args.path)?;
            to_json(&inspect_file(&path)?)
        }
        "read_file" => {
            let args: PathArgs = decode(payload)?;
            let path = registered_path(services, user_id, &args.path)?;
            to_json(&read_file_contents(&path)?)
        }
        "read_file_range" => {
            let args: ReadRangeArgs = decode(payload)?;
            let path = registered_path(services, user_id, &args.path)?;
            to_json(&read_file_range_contents(
                &path,
                args.offset,
                args.max_bytes,
            )?)
        }
        "search_large_file" => {
            let args: SearchArgs = decode(payload)?;
            if args.query.is_empty() || args.query.len() > 1024 {
                return Err(ServiceError::new(
                    "invalid_input",
                    "Enter a search term up to 1,024 characters.",
                    false,
                ));
            }
            let path = registered_path(services, user_id, &args.path)?;
            to_json(&search_large_file_contents(
                &path,
                &args.query,
                args.cursor,
                args.limit,
            )?)
        }
        "write_file" => {
            let args: WriteArgs = decode(payload)?;
            let path = registered_path(services, user_id, &args.path)?;
            to_json(&save_file_atomically(
                &path,
                &args.content,
                args.expected_modified_at,
            )?)
        }
        "read_dir" => {
            let args: PathArgs = decode(payload)?;
            let roots = services
                .store
                .registered_roots(user_id)
                .map_err(|_| ServiceError::internal())?;
            let entries = read_registered_directory(Path::new(&args.path), &roots)
                .map_err(|_| fs_error("The repository folder could not be read."))?;
            to_json(&entries)
        }
        "authorize_document_path" => library_preview::authorize(services, context, payload),
        "resolve_workspace_file_link" => {
            let args: ResolveLinkArgs = decode(payload)?;
            let worktree = workspace_worktree(&services.store, user_id, &args.thread_id)?;
            to_json(&workspace_file_link_entry(&worktree, &args.relative_path)?)
        }
        "create_workspace_entry" => {
            let args: CreateWorkspaceArgs = decode(payload)?;
            let worktree = workspace_worktree(&services.store, user_id, &args.thread_id)?;
            let parent = workspace_directory_path(&worktree, Path::new(&args.parent_path))?;
            to_json(&create_workspace_entry_in_directory(
                &parent, &args.name, args.kind,
            )?)
        }
        "rename_workspace_entry" => {
            let args: RenameWorkspaceArgs = decode(payload)?;
            let worktree = workspace_worktree(&services.store, user_id, &args.thread_id)?;
            let source = workspace_entry_path(&worktree, Path::new(&args.path))?;
            refuse_managed_resource(&worktree, &source)?;
            to_json(&rename_workspace_entry_in_place(&source, &args.name)?)
        }
        "create_markdown_file" => {
            let args: CreateMarkdownArgs = decode(payload)?;
            if args.content.len() > EDITABLE_LIMIT as usize {
                return Err(ServiceError::new(
                    "file_too_large",
                    "This document is too large to save here.",
                    false,
                ));
            }
            let worktree =
                markdown_worktree(&services.store, user_id, &args.thread_id, "creating")?;
            to_json(&create_markdown_file_in_worktree(
                &worktree,
                &args.title,
                &args.content,
            )?)
        }
        "rename_markdown_file" => {
            let args: RenameMarkdownArgs = decode(payload)?;
            to_json(&rename_markdown_file_in_thread(
                &services.store,
                user_id,
                &args.thread_id,
                &args.path,
                &args.title,
            )?)
        }
        "restore_markdown_file" => {
            let args: RestoreMarkdownArgs = decode(payload)?;
            to_json(&restore_markdown_file_in_worktree(
                &services.store,
                user_id,
                &args.thread_id,
                &args.path,
                &args.content,
            )?)
        }
        other if personal_resources::supports(other) => {
            personal_resources::dispatch(services, context, other, payload)
        }
        other => agent_instructions::dispatch(services, context, other, payload),
    }
}

pub(super) fn registered_path(
    services: &Services,
    user_id: &str,
    raw: &str,
) -> Result<std::path::PathBuf, ServiceError> {
    let roots = services
        .store
        .registered_roots(user_id)
        .map_err(|_| ServiceError::internal())?;
    ensure_registered_path(Path::new(raw), &roots)
        .map_err(|_| fs_error("The repository file is unavailable."))
}

fn fs_error(message: &str) -> ServiceError {
    ServiceError::new("io_failed", message, true)
}

#[derive(Deserialize)]
struct PathArgs {
    path: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct ReadRangeArgs {
    path: String,
    offset: u64,
    max_bytes: usize,
}

#[derive(Deserialize)]
struct SearchArgs {
    path: String,
    query: String,
    cursor: u64,
    limit: usize,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct WriteArgs {
    path: String,
    content: String,
    expected_modified_at: Option<u64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct ResolveLinkArgs {
    thread_id: String,
    relative_path: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct CreateWorkspaceArgs {
    thread_id: String,
    parent_path: String,
    name: String,
    kind: FileEntryKind,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct RenameWorkspaceArgs {
    thread_id: String,
    path: String,
    name: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct CreateMarkdownArgs {
    thread_id: String,
    title: String,
    content: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct RenameMarkdownArgs {
    thread_id: String,
    path: String,
    title: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct RestoreMarkdownArgs {
    thread_id: String,
    path: String,
    content: String,
}

#[cfg(test)]
#[path = "filesystem_tests.rs"]
pub(in crate::dispatch) mod tests;
