//! Execution handlers for `artifact_*` MCP tools: one function per tool.
//!
//! Agents address an artifact only by its stable `artifactId`; the root (saved or draft)
//! and folder are resolved here, so an id keeps working after the person saves a draft.
use std::collections::BTreeMap;

use exec_domain::reliability::ServiceError;
use exec_mcp_protocol::tool::{ErrorCode, ToolError};
use serde_json::{json, Map, Value};
use tauri::AppHandle;

use crate::artifacts::events::{emit_agent_opened, emit_updated, ArtifactIdent};
use crate::artifacts::files::{content_dir, not_found, ArtifactGrant, Root};
use crate::artifacts::lock::with_lock;
use crate::artifacts::manifest::read_manifest;
use crate::artifacts::operations::{
    artifact_row, create_artifact_of_kind, find_artifact, list_artifacts, open_artifact,
    read_files, FilePatchEdit, MAX_AGENT_READ_BYTES,
};
use crate::artifacts::operations_write::{
    patch_artifact_file_for_id, write_artifact_files_for_id, EditRequest,
};
use crate::artifacts::page::inspect;

use super::create_kind::create_kind;

type Args = Map<String, Value>;

pub(super) fn execute(
    app: &AppHandle,
    grant: &ArtifactGrant,
    tool: &str,
    args: &Args,
) -> Result<Value, ServiceError> {
    match tool {
        "artifact_list" => list(grant),
        "artifact_open" => open(app, grant, args),
        "artifact_read" => read(grant, args),
        "artifact_write" => write(app, grant, args),
        "artifact_patch" => patch(app, grant, args),
        "artifact_inspect" => {
            let target = resolve(grant, args)?;
            inspect::run(
                app,
                grant,
                target.root,
                &target.slug,
                &target.ident.artifact_id,
                args,
            )
        }
        _ => Err(ServiceError::new(
            "not_found",
            "Unknown artifact tool.",
            false,
        )),
    }
}

/// An artifact addressed by an agent: where it lives and how to announce changes to it.
struct Target {
    root: Root,
    slug: String,
    ident: ArtifactIdent,
}

impl Target {
    /// Keep a file read bound to this ID until its bytes have been copied.
    fn with_read<T>(
        &self,
        grant: &ArtifactGrant,
        read: impl FnOnce() -> Result<T, ServiceError>,
    ) -> Result<T, ServiceError> {
        let content = content_dir(grant, self.root, &self.slug)?;
        with_lock(&content, || {
            if read_manifest(&content)?.id != self.ident.artifact_id {
                return Err(not_found());
            }
            read()
        })
    }
}

fn resolve(grant: &ArtifactGrant, args: &Args) -> Result<Target, ServiceError> {
    let id = required_str(args, "artifact")?;
    let (root, slug) = find_artifact(grant, id)?;
    let ident = ArtifactIdent {
        artifact_id: id.to_owned(),
        slug: slug.clone(),
        draft: root.is_draft(),
    };
    Ok(Target { root, slug, ident })
}

fn list(grant: &ArtifactGrant) -> Result<Value, ServiceError> {
    let mut artifacts = list_artifacts(grant, Root::Saved)?;
    artifacts.extend(list_artifacts(grant, Root::Drafts)?);
    Ok(json!({ "worktree": grant.worktree.to_string_lossy(), "artifacts": artifacts }))
}

fn open(app: &AppHandle, grant: &ArtifactGrant, args: &Args) -> Result<Value, ServiceError> {
    // New work always starts as a draft: nothing lands in the repository until the person saves it.
    if let Some(create) = args.get("create").and_then(Value::as_object) {
        let raw_title = create
            .get("title")
            .and_then(Value::as_str)
            .unwrap_or("Untitled artifact");
        let created =
            create_artifact_of_kind(grant, Root::Drafts, raw_title, create_kind(create)?)?;
        let ident = ArtifactIdent {
            artifact_id: created.artifact_id.clone(),
            slug: created.slug.clone(),
            draft: true,
        };
        emit_agent_opened(app, &grant.thread_id, &ident, &created.title);
        return to_value(&created);
    }
    let target = resolve(grant, args)?;
    let row = target.with_read(grant, || artifact_row(grant, target.root, &target.slug))?;
    if row.artifact_id.as_deref() != Some(&target.ident.artifact_id) {
        return Err(not_found());
    }
    emit_agent_opened(app, &grant.thread_id, &target.ident, &row.title);
    to_value(&row)
}

fn read(grant: &ArtifactGrant, args: &Args) -> Result<Value, ServiceError> {
    let target = resolve(grant, args)?;
    let version = args.get("version").and_then(Value::as_str);
    if args.contains_key("paths") {
        let paths = string_list(args, "paths")?;
        let files = target.with_read(grant, || {
            read_files(
                grant,
                target.root,
                &target.slug,
                version,
                &paths,
                MAX_AGENT_READ_BYTES,
            )
        })?;
        return Ok(json!({ "files": files }));
    }
    let snapshot = open_artifact(
        grant,
        target.root,
        &target.slug,
        Some(&target.ident.artifact_id),
        version,
    )?;
    Ok(json!({
        "artifactId": snapshot.artifact_id,
        "slug": snapshot.slug,
        "title": snapshot.title,
        "draft": snapshot.draft,
        "folder": snapshot.folder,
        "entry": snapshot.entry,
        "currentVersion": snapshot.current_version,
        "activeVersionId": snapshot.active_version_id,
        "versions": snapshot.versions,
        "files": snapshot.files,
    }))
}

fn write(app: &AppHandle, grant: &ArtifactGrant, args: &Args) -> Result<Value, ServiceError> {
    let target = resolve(grant, args)?;
    let mut files = BTreeMap::new();
    if let Some(given) = args.get("files") {
        let object = given
            .as_object()
            .ok_or_else(|| invalid("'files' must be an object."))?;
        for (name, content) in object {
            let text = content
                .as_str()
                .ok_or_else(|| invalid("Each file content must be a string."))?;
            files.insert(name.clone(), text.to_owned());
        }
    }
    let deletes = if args.contains_key("delete") {
        string_list(args, "delete")?
    } else {
        Vec::new()
    };
    let request = EditRequest {
        writes: &files,
        deletes: &deletes,
        summary: args.get("summary").and_then(Value::as_str),
        title: args.get("title").and_then(Value::as_str),
    };
    let record = write_artifact_files_for_id(
        grant,
        target.root,
        &target.slug,
        &target.ident.artifact_id,
        &request,
    )?;
    emit_updated(app, &grant.thread_id, &target.ident, &record.id);
    Ok(json!({
        "artifactId": target.ident.artifact_id,
        "version": record.id,
        "number": record.number,
        "files": record.files,
        "summary": record.summary,
    }))
}

fn patch(app: &AppHandle, grant: &ArtifactGrant, args: &Args) -> Result<Value, ServiceError> {
    let target = resolve(grant, args)?;
    let path = required_str(args, "path")?;
    let edits: Vec<FilePatchEdit> = args
        .get("edits")
        .cloned()
        .ok_or_else(|| invalid("'edits' is required."))
        .and_then(|value| {
            serde_json::from_value(value).map_err(|_| invalid("Invalid 'edits' array."))
        })?;
    let summary = args.get("summary").and_then(Value::as_str);
    let record = patch_artifact_file_for_id(
        grant,
        target.root,
        &target.slug,
        &target.ident.artifact_id,
        path,
        &edits,
        summary,
    )?;
    emit_updated(app, &grant.thread_id, &target.ident, &record.id);
    Ok(json!({
        "artifactId": target.ident.artifact_id,
        "version": record.id,
        "number": record.number,
        "files": record.files,
    }))
}

fn invalid(message: &str) -> ServiceError {
    ServiceError::new("invalid_arguments", message, false)
}

fn to_value<T: serde::Serialize>(value: &T) -> Result<Value, ServiceError> {
    serde_json::to_value(value)
        .map_err(|_| ServiceError::new("unavailable", "Failed to serialize the result.", true))
}

fn required_str<'a>(args: &'a Args, key: &str) -> Result<&'a str, ServiceError> {
    args.get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| {
            ServiceError::new("invalid_arguments", format!("'{key}' is required."), false)
        })
}

fn string_list(args: &Args, key: &str) -> Result<Vec<String>, ServiceError> {
    args.get(key)
        .and_then(Value::as_array)
        .ok_or_else(|| {
            ServiceError::new(
                "invalid_arguments",
                format!("'{key}' must be an array of strings."),
                false,
            )
        })?
        .iter()
        .map(|item| {
            item.as_str().map(str::to_owned).ok_or_else(|| {
                ServiceError::new(
                    "invalid_arguments",
                    format!("'{key}' must be an array of strings."),
                    false,
                )
            })
        })
        .collect()
}

pub(super) fn to_tool_error(error: ServiceError) -> ToolError {
    let code = match error.code.as_str() {
        "invalid_arguments" | "too_large" => ErrorCode::InvalidArguments,
        "not_found" => ErrorCode::NotFound,
        "signed_out" => ErrorCode::NotAllowed,
        _ => ErrorCode::ToolFailed,
    };
    ToolError::new(code, error.message)
}

#[cfg(test)]
#[path = "read_identity_tests.rs"]
mod tests;
