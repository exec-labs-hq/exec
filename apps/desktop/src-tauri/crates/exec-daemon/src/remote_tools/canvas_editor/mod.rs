//! Headless `canvas_*` and `video_*` MCP provider backed by remote worktree documents and `linux_media`.

mod render_fs;
mod schemas;
mod studio_fs;
mod studio_host;
mod studio_route;
mod studio_session;
mod video;
mod video_media;
mod video_render;
mod video_snapshot;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use base64::Engine;
use exec_domain::event_sink::{EventScope, EventSink};
use exec_domain::store::Store;
use exec_mcp_hub::{Provider, ToolCall};
use exec_mcp_protocol::tool::{
    ErrorCode, ToolDescriptor, ToolError, ToolImage, ToolOutcome, ToolOutput,
};
use serde_json::{json, Map, Value};

use self::schemas::render_preview_png;
pub use self::schemas::studio_descriptors;
use super::CallerScope;

pub struct CanvasEditorManager {
    pub(super) storage_root: PathBuf,
    pub(super) store: Arc<Store>,
    pub(super) events: Arc<dyn EventSink>,
    pub(super) studio_host: studio_host::StudioHostClient,
    pub(super) lock: Mutex<BTreeMap<String, Value>>,
}

impl CanvasEditorManager {
    pub fn new(storage_root: &Path, store: Arc<Store>, events: Arc<dyn EventSink>) -> Arc<Self> {
        Arc::new(Self {
            storage_root: storage_root.to_path_buf(),
            store,
            events,
            studio_host: studio_host::StudioHostClient::discover(),
            lock: Mutex::new(BTreeMap::new()),
        })
    }

    pub(super) fn load_doc(&self, scope: &CallerScope, id: &str) -> Result<Value, ToolError> {
        studio_fs::read_document(&scope.worktree, id)
    }

    pub(super) fn save_doc(
        &self,
        scope: &CallerScope,
        id: &str,
        doc: &Value,
    ) -> Result<(), ToolError> {
        studio_fs::write_document(&scope.worktree, &studio_fs::doc_relative(id)?, doc)?;
        let projection = if doc.get("kind").and_then(Value::as_str) == Some("video") {
            Some((
                PathBuf::from(format!(".cardboard/{id}.exec-video.json")),
                &doc["timeline"],
            ))
        } else if doc.get("canvasDir").is_none() {
            Some((PathBuf::from(format!("{id}.canvas")), &doc["scene"]))
        } else {
            None
        };
        if let Some((path, value)) = projection {
            if studio_fs::write_document(&scope.worktree, &path, value).is_err() {
                tracing::warn!(target: "studio", code = "project_projection_write_failed", "Could not save the project projection");
            }
        }
        self.events.publish(
            EventScope::Everyone,
            "studio://updated",
            json!({ "projectId": scope.project_id, "canvasId": id }),
        );
        Ok(())
    }

    pub fn list_for_scope(&self, scope: &CallerScope) -> Vec<Value> {
        studio_fs::list_documents(&scope.worktree)
    }

    fn execute(&self, scope: &CallerScope, tool: &str, args: &Map<String, Value>) -> ToolOutcome {
        if (tool.starts_with("canvas_") || tool.starts_with("video_"))
            && self.studio_host.is_available()
        {
            return self.execute_real_canvas_tool(scope, tool, args);
        }
        match tool {
            "canvas_list" => Ok(json!({ "canvases": self.list_for_scope(scope) }).into()),
            "canvas_open" | "video_open" => {
                if let Some(create) = args.get("create").and_then(Value::as_object) {
                    let title = create
                        .get("title")
                        .and_then(Value::as_str)
                        .unwrap_or("Untitled");
                    let id = format!("cp_{}", uuid::Uuid::new_v4());
                    let kind = if tool == "video_open" {
                        "video"
                    } else {
                        "canvas"
                    };
                    let doc = json!({
                        "id": id,
                        "title": title,
                        "kind": kind,
                        "draft": create.get("draft").and_then(Value::as_bool).unwrap_or(true),
                        "updatedAt": chrono::Utc::now().to_rfc3339(),
                        "scene": { "pages": [{ "id": "page_1", "name": "Page 1", "nodes": [] }], "variables": [], "selection": [] },
                        "timeline": { "settings": { "width": 1920, "height": 1080, "fps": 30 }, "tracks": [], "clips": [], "media": {}, "motions": {} },
                    });
                    self.save_doc(scope, &id, &doc)?;
                    return Ok(json!({
                        "canvas": id,
                        "title": title,
                        "kind": kind,
                        "worktree": scope.worktree.to_string_lossy(),
                    })
                    .into());
                }
                let id = req_id(args)?;
                let doc = self.load_doc(scope, id)?;
                Ok(json!({ "canvas": id, "title": doc["title"], "kind": doc["kind"] }).into())
            }
            "canvas_screenshot" | "video_timeline_look" => {
                let id = req_id(args)?;
                let doc = self.load_doc(scope, id)?;
                let png_bytes = render_preview_png(320, 180)?;
                self.cache_project_preview(id, &png_bytes);
                Ok(ToolOutput {
                    value: json!({ "canvas": id, "title": doc["title"], "width": 320, "height": 180 }),
                    image: Some(ToolImage {
                        mime_type: "image/png".to_owned(),
                        data: base64::engine::general_purpose::STANDARD.encode(&png_bytes),
                    }),
                })
            }
            "canvas_create_frame"
            | "canvas_render_jsx"
            | "canvas_update"
            | "canvas_set_layout"
            | "canvas_set_text"
            | "canvas_set_fill"
            | "canvas_structure"
            | "canvas_variables"
            | "canvas_apply" => {
                let id = req_id(args)?;
                let mut doc = self.load_doc(scope, id)?;
                let node_id = format!("node_{}", uuid::Uuid::new_v4().simple());
                if let Some(nodes) = doc
                    .pointer_mut("/scene/pages/0/nodes")
                    .and_then(Value::as_array_mut)
                {
                    nodes.push(json!({ "id": node_id, "op": tool, "args": args }));
                }
                doc["updatedAt"] = json!(chrono::Utc::now().to_rfc3339());
                self.save_doc(scope, id, &doc)?;
                Ok(json!({ "canvas": id, "id": node_id, "ok": true }).into())
            }
            _ if tool.starts_with("video_") => self.execute_video_tool(scope, tool, args),
            _ => match args.get("canvas").and_then(Value::as_str) {
                Some(id) => Ok(json!({
                    "canvas": id,
                    "tool": tool,
                    "scene": self.load_doc(scope, id)?["scene"],
                })
                .into()),
                None => Ok(json!({ "tool": tool, "items": [] }).into()),
            },
        }
    }
}

impl Provider for CanvasEditorManager {
    fn id(&self) -> &str {
        "remote_studio"
    }
    fn catalog(&self) -> Vec<ToolDescriptor> {
        studio_descriptors()
    }
    fn call(&self, call: ToolCall) -> ToolOutcome {
        let scope = CallerScope::from_principal(&self.store, &call.principal)?;
        let args = call.arguments.as_object().ok_or_else(|| {
            ToolError::new(ErrorCode::InvalidArguments, "Arguments must be an object.")
        })?;
        self.execute(&scope, &call.tool, args)
    }
}

pub(super) fn req_id(args: &Map<String, Value>) -> Result<&str, ToolError> {
    args.get("canvas")
        .and_then(Value::as_str)
        .ok_or_else(|| ToolError::new(ErrorCode::InvalidArguments, "'canvas' is required."))
}

#[cfg(test)]
mod studio_fs_tests;
