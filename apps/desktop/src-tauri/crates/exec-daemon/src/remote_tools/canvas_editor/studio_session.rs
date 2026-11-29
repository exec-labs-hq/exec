//! Session lifecycle, project creation, and Skia screenshot capture for headless Studio.

use std::fs;
use std::path::{Path, PathBuf};

use base64::Engine;
use exec_domain::fs::{scoped_rename_directory, scoped_write};
use exec_mcp_protocol::tool::{ErrorCode, ToolError, ToolImage, ToolOutcome, ToolOutput};
use serde_json::{json, Map, Value};

use super::studio_fs::{filesystem_error, project_relative, CheckedDirectory, STUDIO_ROOT};
use super::video_snapshot::MAX_FRAME_BYTES;
use super::{req_id, CanvasEditorManager};
use crate::remote_tools::CallerScope;

impl CanvasEditorManager {
    pub(super) fn open_or_create_real_canvas(
        &self,
        scope: &CallerScope,
        args: &Map<String, Value>,
        is_video: bool,
    ) -> ToolOutcome {
        let kind = if is_video { "video" } else { "canvas" };
        if let Some(create) = args.get("create").and_then(Value::as_object) {
            let title = create
                .get("title")
                .and_then(Value::as_str)
                .unwrap_or("Untitled");
            let draft = create.get("draft").and_then(Value::as_bool).unwrap_or(true);
            let staged_relative = Path::new(STUDIO_ROOT)
                .join(format!("canvas_{}.canvas", uuid::Uuid::new_v4().simple()));
            let stage = CheckedDirectory::open(&scope.worktree, staged_relative.clone(), true)?;
            stage.verify(&scope.worktree)?;
            let created = self.studio_host.call(
                "project.create",
                json!({ "projectDir": stage.path, "title": title }),
                None,
            )?;
            stage.verify_project(&scope.worktree)?;
            let id = created["projectId"]
                .as_str()
                .ok_or_else(|| ToolError::new(ErrorCode::Internal, "Missing projectId."))?
                .to_owned();
            let final_relative = project_relative(&id)?;
            scoped_rename_directory(&scope.worktree, &staged_relative, &final_relative)
                .map_err(|_| filesystem_error())?;
            let project = CheckedDirectory::open(&scope.worktree, final_relative, false)?;
            project.verify_project(&scope.worktree)?;
            let (wiring_dir, blob_dir) = self.session_aux_dirs(&id)?;
            self.studio_host.call(
                "project.open",
                json!({
                    "projectDir": project.path,
                    "wiringDir": wiring_dir,
                    "blobDir": blob_dir,
                    "clientId": format!("cli_{id}"),
                    "actor": "person:owner",
                }),
                Some(&blob_dir),
            )?;
            project.verify(&scope.worktree)?;
            let doc = json!({
                "id": id,
                "title": title,
                "kind": kind,
                "draft": draft,
                "updatedAt": chrono::Utc::now().to_rfc3339(),
                "scene": { "pages": [{ "id": "page_1", "name": "Page 1", "nodes": [] }] },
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
        let _ = self.ensure_real_session_open(scope, id)?;
        let doc = self.load_doc(scope, id)?;
        Ok(json!({ "canvas": id, "title": doc["title"], "kind": doc["kind"] }).into())
    }

    pub(super) fn capture_real_canvas_screenshot(
        &self,
        scope: &CallerScope,
        args: &Map<String, Value>,
    ) -> ToolOutcome {
        let (proj_id, blob_dir) = self.ensure_real_session_open(scope, req_id(args)?)?;
        let max_side = args
            .get("max_side")
            .and_then(Value::as_u64)
            .unwrap_or(1000)
            .clamp(64, 2048);
        let mut shot_args = json!({ "projectId": proj_id, "maxSide": max_side });
        if let Some(nid) = args.get("id").and_then(Value::as_str) {
            shot_args["nodeId"] = json!(nid);
        }
        if let Some(pid) = args.get("page").and_then(Value::as_str) {
            shot_args["pageId"] = json!(pid);
        }
        let shot = self
            .studio_host
            .call("screenshot", shot_args, Some(&blob_dir))?;
        let png_b64 = shot["png"]
            .as_str()
            .ok_or_else(|| ToolError::new(ErrorCode::ToolFailed, "Missing PNG from Studio."))?
            .to_owned();
        if let Ok(raw) = base64::engine::general_purpose::STANDARD.decode(&png_b64) {
            self.cache_project_preview(&proj_id, &raw);
        }
        Ok(ToolOutput {
            value: json!({
                "canvas": proj_id,
                "width": shot["width"],
                "height": shot["height"],
                "revision": shot["revision"],
            }),
            image: Some(ToolImage {
                mime_type: "image/png".to_owned(),
                data: png_b64,
            }),
        })
    }

    pub(super) fn ensure_real_session_open(
        &self,
        scope: &CallerScope,
        id: &str,
    ) -> Result<(String, PathBuf), ToolError> {
        let _doc = self.load_doc(scope, id)?;
        let project = CheckedDirectory::open(&scope.worktree, project_relative(id)?, false)?;
        project.verify_project(&scope.worktree)?;
        let (wiring_dir, blob_dir) = self.session_aux_dirs(id)?;
        let clean_open = json!({
            "projectDir": project.path,
            "wiringDir": wiring_dir,
            "blobDir": blob_dir,
            "clientId": format!("cli_{id}"),
            "actor": "person:owner",
        });
        if self
            .studio_host
            .call("project.open", clean_open.clone(), Some(&blob_dir))
            .is_err()
        {
            let _ = self
                .studio_host
                .call("project.unload", json!({ "projectId": id }), None);
            project.verify_project(&scope.worktree)?;
            self.studio_host
                .call("project.open", clean_open, Some(&blob_dir))?;
        }
        if let Err(error) = project.verify(&scope.worktree) {
            let _ = self
                .studio_host
                .call("project.unload", json!({ "projectId": id }), None);
            return Err(error);
        }
        Ok((id.to_owned(), blob_dir))
    }

    pub(super) fn session_aux_dirs(&self, id: &str) -> Result<(PathBuf, PathBuf), ToolError> {
        project_relative(id)?;
        fs::create_dir_all(&self.storage_root).map_err(|_| filesystem_error())?;
        let base = Path::new("host_io").join(id);
        let wiring = CheckedDirectory::open(&self.storage_root, base.join("wiring"), true)?;
        let blobs = CheckedDirectory::open(&self.storage_root, base.join("blobs"), true)?;
        Ok((wiring.path, blobs.path))
    }

    pub(super) fn cache_project_preview(&self, id: &str, preview: &[u8]) {
        let cache = || -> Result<(), ToolError> {
            project_relative(id)?;
            if preview.len() as u64 > MAX_FRAME_BYTES {
                return Err(filesystem_error());
            }
            fs::create_dir_all(&self.storage_root).map_err(|_| filesystem_error())?;
            scoped_write(&self.storage_root, Path::new(&format!("{id}.png")), preview)
                .map_err(|_| filesystem_error())
        };
        if cache().is_err() {
            tracing::warn!(target: "studio", code = "preview_cache_write_failed", "Could not store the project preview");
        }
    }

    pub(super) fn touch_doc_timestamp(&self, scope: &CallerScope, id: &str) {
        if let Ok(mut doc) = self.load_doc(scope, id) {
            doc["updatedAt"] = json!(chrono::Utc::now().to_rfc3339());
            let _ = self.save_doc(scope, id, &doc);
        }
    }
}
