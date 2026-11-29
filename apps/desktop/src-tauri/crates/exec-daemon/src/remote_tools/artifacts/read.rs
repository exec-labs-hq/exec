//! Artifact filesystem helpers, sanitization, and MCP descriptors.

use std::fs;
use std::path::{Component, Path, PathBuf};

use exec_domain::manifests::artifact::{
    manifest_is_valid, ArtifactManifest, MANIFEST_FILE, VERSIONS_FILE,
};
use exec_mcp_protocol::tool::{Effect, ErrorCode, ToolClass, ToolDescriptor, ToolError};
use serde_json::{json, Map, Value};

pub(super) fn read_manifest(dir: &Path) -> Option<ArtifactManifest> {
    serde_json::from_slice::<ArtifactManifest>(&fs::read(dir.join(MANIFEST_FILE)).ok()?)
        .ok()
        .filter(manifest_is_valid)
}

pub(super) fn req_str<'a>(args: &'a Map<String, Value>, k: &str) -> Result<&'a str, ToolError> {
    args.get(k)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| ToolError::new(ErrorCode::InvalidArguments, format!("'{k}' is required.")))
}

pub(super) fn sanitize_slug(raw: &str) -> String {
    let s: String = raw
        .to_ascii_lowercase()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect::<String>()
        .split('-')
        .filter(|p| !p.is_empty())
        .collect::<Vec<_>>()
        .join("-");
    if s.is_empty() {
        "artifact".into()
    } else {
        s.chars().take(64).collect()
    }
}

pub(super) fn unique_slug(root: &Path, base: &str) -> String {
    if !root.join(base).exists() {
        return base.to_owned();
    }
    (2..1000)
        .map(|n| format!("{base}-{n}"))
        .find(|c| !root.join(c).exists())
        .unwrap_or_else(|| format!("{base}-{}", uuid::Uuid::new_v4()))
}

pub(super) fn validate_rel_path(raw: &str) -> Result<PathBuf, ToolError> {
    if raw.trim().is_empty()
        || raw.contains('\0')
        || raw.len() > 256
        || raw == MANIFEST_FILE
        || raw == VERSIONS_FILE
    {
        return Err(ToolError::new(
            ErrorCode::InvalidArguments,
            "Invalid relative artifact file path.",
        ));
    }
    let mut clean = PathBuf::new();
    for comp in Path::new(raw).components() {
        match comp {
            Component::Normal(seg) if !seg.to_string_lossy().starts_with('.') => clean.push(seg),
            _ => {
                return Err(ToolError::new(
                    ErrorCode::InvalidArguments,
                    "Path traversal denied.",
                ))
            }
        }
    }
    (!clean.as_os_str().is_empty())
        .then_some(clean)
        .ok_or_else(|| ToolError::new(ErrorCode::InvalidArguments, "Empty path."))
}

pub(super) fn strip_tags(html: &str) -> String {
    let (mut out, mut in_tag) = (String::new(), false);
    for ch in html.chars() {
        if ch == '<' {
            in_tag = true;
        } else if ch == '>' {
            in_tag = false;
            out.push(' ');
        } else if !in_tag {
            out.push(ch);
        }
    }
    out.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(8000)
        .collect()
}

pub(super) fn copy_dir_recursive(src: &Path, dst: &Path) -> Result<(), String> {
    fs::create_dir_all(dst).map_err(|e| e.to_string())?;
    for e in fs::read_dir(src).map_err(|e| e.to_string())?.flatten() {
        let ty = e.file_type().map_err(|e| e.to_string())?;
        if ty.is_symlink() {
            continue;
        }
        let target = dst.join(e.file_name());
        if ty.is_dir() {
            copy_dir_recursive(&e.path(), &target)?;
        } else if ty.is_file() {
            fs::copy(e.path(), target).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

pub fn artifact_descriptors() -> Vec<ToolDescriptor> {
    let mk = |name: &str, desc: &str, props: Value, req: &[&str], effect: Effect| ToolDescriptor {
        name: name.to_owned(),
        title: None,
        description: desc.to_owned(),
        input_schema: json!({
            "type": "object",
            "properties": props,
            "required": req,
            "additionalProperties": false,
        }),
        effect,
        timeout_ms: Some(30_000),
        max_in_flight: None,
        class: ToolClass::Call,
        scope: None,
    };
    let art = json!({ "type": "string" });
    vec![
        mk(
            "artifact_list",
            "List artifacts and drafts in the active workspace.",
            json!({}),
            &[],
            Effect::Read,
        ),
        mk(
            "artifact_open",
            "Create a new draft artifact or open an existing one.",
            json!({
                "artifact": art,
                "create": {
                    "type": "object",
                    "properties": {
                        "title": { "type": "string" },
                        "kind": { "type": "string", "enum": ["artifact"] },
                    },
                    "required": ["title"],
                    "additionalProperties": false,
                },
            }),
            &[],
            Effect::Write,
        ),
        mk(
            "artifact_read",
            "Read an artifact's file list/history or file contents.",
            json!({
                "artifact": art,
                "version": { "type": "string" },
                "paths": { "type": "array", "items": { "type": "string" } },
            }),
            &["artifact"],
            Effect::Read,
        ),
        mk(
            "artifact_write",
            "Write or delete files in an artifact as a new version.",
            json!({
                "artifact": art,
                "files": { "type": "object", "additionalProperties": { "type": "string" } },
                "delete": { "type": "array", "items": { "type": "string" } },
                "summary": { "type": "string" },
                "title": { "type": "string" },
            }),
            &["artifact"],
            Effect::Write,
        ),
        mk(
            "artifact_patch",
            "Apply exact-text edits to one artifact file.",
            json!({
                "artifact": art,
                "path": { "type": "string" },
                "edits": { "type": "array", "items": { "type": "object" } },
                "summary": { "type": "string" },
            }),
            &["artifact", "path", "edits"],
            Effect::Write,
        ),
        mk(
            "artifact_inspect",
            "Inspect rendered artifact page text and sandboxed errors.",
            json!({
                "artifact": art,
                "version": { "type": "string" },
                "action": { "type": "string" },
                "ref": { "type": "integer" },
                "text": { "type": "string" },
                "selector": { "type": "string" },
                "clear": { "type": "boolean" },
                "submit": { "type": "boolean" },
                "direction": { "type": "string" },
                "amount": { "type": "integer" },
                "key": { "type": "string" },
                "expression": { "type": "string" },
            }),
            &["artifact"],
            Effect::Write,
        ),
    ]
}
