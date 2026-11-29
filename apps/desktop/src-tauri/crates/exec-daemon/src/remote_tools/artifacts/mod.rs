//! Headless `artifact_*` MCP provider scoped strictly to conversation & repository worktree roots.

mod console;
mod files_io;
mod mutate;
pub mod read;

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use exec_domain::event_sink::EventSink;
use exec_domain::fs::scoped_directory_names;
use exec_domain::manifests::artifact::{
    is_valid_artifact_id, manifest_is_valid, ArtifactManifest, MANIFEST_FILE,
};
use exec_domain::store::Store;
use exec_mcp_hub::{Provider, ToolCall};
use exec_mcp_protocol::tool::{ErrorCode, ToolDescriptor, ToolError, ToolOutcome, ToolOutput};
use serde_json::{json, Map, Value};

use self::read::{
    artifact_descriptors, read_manifest, req_str, sanitize_slug, strip_tags, validate_rel_path,
};
use super::CallerScope;

pub struct ArtifactManager {
    pub(super) conversations_root: PathBuf,
    pub(super) store: Arc<Store>,
    pub(super) events: Arc<dyn EventSink>,
    pub(super) write_lock: Mutex<()>,
}

impl ArtifactManager {
    pub fn new(
        conversations_root: PathBuf,
        store: Arc<Store>,
        events: Arc<dyn EventSink>,
    ) -> Arc<Self> {
        Arc::new(Self {
            conversations_root,
            store,
            events,
            write_lock: Mutex::new(()),
        })
    }

    pub(super) fn draft_root(&self, scope: &CallerScope) -> PathBuf {
        self.conversations_root
            .join(sanitize_slug(scope.artifact_key()))
            .join("artifacts")
    }

    pub(super) fn saved_root(scope: &CallerScope) -> PathBuf {
        scope.worktree.join("artifacts")
    }

    pub(super) fn wiring_dir(&self, scope: &CallerScope, draft: bool, slug: &str) -> PathBuf {
        if draft {
            self.draft_root(scope).join(".wiring").join(slug)
        } else {
            scope.worktree.join(".exec").join("artifacts").join(slug)
        }
    }

    fn storage_root<'a>(&'a self, scope: &'a CallerScope, draft: bool) -> &'a Path {
        if draft {
            &self.conversations_root
        } else {
            &scope.worktree
        }
    }

    pub(super) fn locate(
        &self,
        scope: &CallerScope,
        artifact_id: &str,
    ) -> Result<(bool, String, PathBuf, ArtifactManifest), ToolError> {
        if !is_valid_artifact_id(artifact_id) {
            return Err(ToolError::new(
                ErrorCode::InvalidArguments,
                "Invalid artifact id.",
            ));
        }
        for (draft, root) in [
            (false, Self::saved_root(scope)),
            (true, self.draft_root(scope)),
        ] {
            let anchor = self.storage_root(scope, draft);
            let files = files_io::relative(anchor, &root)
                .ok()
                .and_then(|relative| scoped_directory_names(anchor, relative).ok());
            for name in files.into_iter().flatten().flatten() {
                let Some(slug) = name.to_str().filter(|slug| !slug.starts_with('.')) else {
                    continue;
                };
                let dir = root.join(&name);
                let Some(manifest) = files_io::read(
                    anchor,
                    &dir.join(MANIFEST_FILE),
                    files_io::MAX_MANIFEST_BYTES,
                )
                .ok()
                .and_then(|bytes| serde_json::from_slice::<ArtifactManifest>(&bytes).ok())
                .filter(|manifest| manifest_is_valid(manifest) && manifest.id == artifact_id) else {
                    continue;
                };
                return Ok((draft, slug.to_owned(), dir, manifest));
            }
        }
        Err(ToolError::new(
            ErrorCode::NotFound,
            "Artifact not found in this workspace.",
        ))
    }

    pub fn list_for_scope(&self, scope: &CallerScope) -> Vec<Value> {
        let mut rows = Vec::new();
        for (draft, root) in [
            (false, Self::saved_root(scope)),
            (true, self.draft_root(scope)),
        ] {
            for entry in fs::read_dir(&root).into_iter().flatten().flatten() {
                let name = entry.file_name().to_string_lossy().into_owned();
                if name.starts_with('.')
                    || !entry
                        .file_type()
                        .is_ok_and(|t| t.is_dir() && !t.is_symlink())
                {
                    continue;
                }
                if let Some(m) = read_manifest(&entry.path()) {
                    let folder = if draft {
                        format!("drafts/{name}")
                    } else {
                        format!("artifacts/{name}")
                    };
                    rows.push(json!({
                        "artifactId": m.id,
                        "slug": name,
                        "title": m.title,
                        "entry": m.entry,
                        "currentVersion": m.current_version,
                        "files": m.files,
                        "folder": folder,
                        "updatedAt": m.updated_at,
                        "draft": draft,
                        "missing": false,
                    }));
                }
            }
        }
        rows.sort_by(|a, b| a["slug"].as_str().cmp(&b["slug"].as_str()));
        rows
    }

    fn call_scoped(
        &self,
        scope: &CallerScope,
        tool: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, ToolError> {
        match tool {
            "artifact_list" => Ok(json!({
                "worktree": scope.worktree.to_string_lossy(),
                "artifacts": self.list_for_scope(scope),
            })),
            "artifact_open" => {
                if let Some(create) = args.get("create").and_then(Value::as_object) {
                    return self.create_draft(scope, create);
                }
                let (draft, slug, _, m) = self.locate(scope, req_str(args, "artifact")?)?;
                Ok(json!({
                    "artifactId": m.id,
                    "slug": slug,
                    "title": m.title,
                    "draft": draft,
                    "entry": m.entry,
                    "currentVersion": m.current_version,
                    "files": m.files,
                }))
            }
            "artifact_read" => self.read_artifact(scope, args),
            "artifact_write" | "artifact_patch" => self.mutate_files(scope, tool, args),
            "artifact_inspect" => {
                let (_, _, dir, m) = self.locate(scope, req_str(args, "artifact")?)?;
                let entry = m.entry.as_deref().unwrap_or("index.html");
                let html =
                    fs::read_to_string(dir.join(validate_rel_path(entry)?)).unwrap_or_default();
                let errors: Vec<Value> = (html.contains("https://") || html.contains("http://"))
                    .then(|| {
                        json!({
                            "kind": "blocked_network",
                            "message": "External HTTP(S) resources are blocked inside sandboxed artifacts.",
                        })
                    })
                    .into_iter()
                    .collect();
                Ok(json!({
                    "artifactId": m.id,
                    "entry": entry,
                    "text": strip_tags(&html),
                    "errors": errors,
                }))
            }
            _ => Err(ToolError::new(
                ErrorCode::NotFound,
                "Unknown artifact tool.",
            )),
        }
    }
}

impl Provider for ArtifactManager {
    fn id(&self) -> &str {
        "remote_artifacts"
    }
    fn catalog(&self) -> Vec<ToolDescriptor> {
        artifact_descriptors()
    }
    fn call(&self, call: ToolCall) -> ToolOutcome {
        let scope = CallerScope::from_principal(&self.store, &call.principal)?;
        let args = call.arguments.as_object().ok_or_else(|| {
            ToolError::new(
                ErrorCode::InvalidArguments,
                "Tool arguments must be an object.",
            )
        })?;
        self.call_scoped(&scope, &call.tool, args)
            .map(ToolOutput::from)
    }
}
