//! Console inspection, publish/discard actions, and versioned file reads for `ArtifactManager`.

use std::collections::BTreeMap;
use std::fs;

use exec_domain::manifests::artifact::{ArtifactVersionsLog, VERSIONS_FILE};
use exec_domain::reliability::ServiceError;
use exec_mcp_protocol::tool::{ErrorCode, ToolError};
use serde_json::{json, Map, Value};

use super::read::{copy_dir_recursive, req_str, validate_rel_path};
use super::ArtifactManager;
use crate::remote_tools::CallerScope;

const MAX_READ_BYTES: usize = 256 * 1024;

impl ArtifactManager {
    pub fn state_for_scope(
        &self,
        scope: &CallerScope,
        artifact_id: Option<&str>,
        include_files: bool,
    ) -> Result<Value, ServiceError> {
        let selected = match artifact_id {
            Some(id) => {
                let (draft, slug, dir, m) = self
                    .locate(scope, id)
                    .map_err(|e| ServiceError::new("not_found", e.message, false))?;
                let contents = include_files.then(|| {
                    m.files
                        .iter()
                        .filter_map(|f| {
                            validate_rel_path(f)
                                .ok()
                                .and_then(|r| fs::read_to_string(dir.join(r)).ok())
                                .map(|t| (f.clone(), t))
                        })
                        .collect::<BTreeMap<_, _>>()
                });
                Some(json!({
                    "artifactId": m.id,
                    "slug": slug,
                    "title": m.title,
                    "draft": draft,
                    "entry": m.entry,
                    "currentVersion": m.current_version,
                    "files": m.files,
                    "contents": contents,
                }))
            }
            None => None,
        };
        Ok(json!({ "artifacts": self.list_for_scope(scope), "selectedArtifact": selected }))
    }

    pub fn action_for_scope(
        &self,
        scope: &CallerScope,
        action: &str,
        args: &Value,
    ) -> Result<Value, ServiceError> {
        let id = args
            .get("artifact_id")
            .or_else(|| args.get("artifactId"))
            .and_then(Value::as_str)
            .ok_or_else(|| ServiceError::new("invalid_request", "Provide 'artifact_id'.", false))?;
        match action {
            "artifact_publish" => {
                let _g = self.write_lock.lock().unwrap_or_else(|p| p.into_inner());
                let (draft, slug, src_dir, m) = self
                    .locate(scope, id)
                    .map_err(|e| ServiceError::new("not_found", e.message, false))?;
                if !draft {
                    return Ok(json!({ "artifactId": m.id, "slug": slug, "draft": false }));
                }
                copy_dir_recursive(&src_dir, &Self::saved_root(scope).join(&slug))
                    .map_err(|e| ServiceError::new("unavailable", e, false))?;
                let src_w = self.wiring_dir(scope, true, &slug);
                let dst_w = self.wiring_dir(scope, false, &slug);
                if src_w.is_dir() {
                    let _ = copy_dir_recursive(&src_w, &dst_w);
                }
                let _ = (fs::remove_dir_all(&src_dir), fs::remove_dir_all(&src_w));
                Ok(json!({
                    "artifactId": m.id,
                    "slug": slug,
                    "draft": false,
                    "folder": format!("artifacts/{slug}"),
                }))
            }
            "artifact_discard" => {
                let _g = self.write_lock.lock().unwrap_or_else(|p| p.into_inner());
                let (draft, slug, src_dir, _) = self
                    .locate(scope, id)
                    .map_err(|e| ServiceError::new("not_found", e.message, false))?;
                if !draft {
                    return Err(ServiceError::new(
                        "invalid_request",
                        "Only draft artifacts can be discarded.",
                        false,
                    ));
                }
                let _ = (
                    fs::remove_dir_all(&src_dir),
                    fs::remove_dir_all(self.wiring_dir(scope, true, &slug)),
                );
                Ok(json!({ "discarded": id }))
            }
            "artifact_read" => self.state_for_scope(scope, Some(id), true),
            _ => Err(ServiceError::new(
                "invalid_request",
                "Unsupported artifact action.",
                false,
            )),
        }
    }

    pub(super) fn read_artifact(
        &self,
        scope: &CallerScope,
        args: &Map<String, Value>,
    ) -> Result<Value, ToolError> {
        let (draft, slug, dir, m) = self.locate(scope, req_str(args, "artifact")?)?;
        let wiring = self.wiring_dir(scope, draft, &slug);
        let log: ArtifactVersionsLog = fs::read(wiring.join(VERSIONS_FILE))
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default();
        let src_dir = match args.get("version").and_then(Value::as_str) {
            Some(v) => wiring.join("versions").join(validate_rel_path(v)?),
            None => dir,
        };
        if let Some(paths) = args.get("paths").and_then(Value::as_array) {
            let (mut budget, mut out) = (MAX_READ_BYTES, Vec::new());
            for item in paths.iter().take(16) {
                let p = item.as_str().ok_or_else(|| {
                    ToolError::new(ErrorCode::InvalidArguments, "paths must be strings.")
                })?;
                let content =
                    fs::read_to_string(src_dir.join(validate_rel_path(p)?)).map_err(|_| {
                        ToolError::new(ErrorCode::NotFound, "Requested file not found.")
                    })?;
                if content.len() > budget {
                    return Err(ToolError::new(
                        ErrorCode::InvalidArguments,
                        "Read exceeds 256 KiB budget.",
                    ));
                }
                budget -= content.len();
                out.push(json!({ "path": p, "content": content }));
            }
            return Ok(json!({ "files": out }));
        }
        Ok(json!({
            "artifactId": m.id,
            "slug": slug,
            "title": m.title,
            "draft": draft,
            "folder": if draft { format!("drafts/{slug}") } else { format!("artifacts/{slug}") },
            "entry": m.entry,
            "currentVersion": m.current_version,
            "activeVersionId": log.versions.last().map(|v| &v.id),
            "versions": log.versions,
            "files": m.files,
        }))
    }
}
