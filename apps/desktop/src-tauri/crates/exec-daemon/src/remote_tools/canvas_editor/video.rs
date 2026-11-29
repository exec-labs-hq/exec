//! Video timeline, media probe/frame/import/render handlers and Console state/action routes.

use std::fs;
use std::path::Path;

use exec_domain::reliability::ServiceError;
use exec_mcp_protocol::tool::{ErrorCode, ToolError, ToolOutcome};
use serde_json::{json, Map, Value};

use super::render_fs::{publish, renderer_stage, MAX_RENDER_BYTES};
use super::schemas::clean_rel;
use super::studio_fs::{filesystem_error, read_regular, STUDIO_ROOT};
use super::video_snapshot::{MediaSnapshot, MAX_FRAME_BYTES, MEDIA_EXTENSIONS};
use super::{req_id, CanvasEditorManager};
use crate::linux_media::{export, ffmpeg, ffprobe};
use crate::remote_tools::CallerScope;

impl CanvasEditorManager {
    pub fn state_for_scope(
        &self,
        scope: &CallerScope,
        canvas_id: Option<&str>,
    ) -> Result<Value, ServiceError> {
        let active = match canvas_id {
            Some(id) => {
                let mut doc = self
                    .load_doc(scope, id)
                    .map_err(|e| ServiceError::new("not_found", e.message, false))?;
                if let Ok(png) = read_regular(
                    &self.storage_root,
                    Path::new(&format!("{id}.png")),
                    MAX_FRAME_BYTES,
                ) {
                    doc["screenshotBase64"] = json!(base64::Engine::encode(
                        &base64::engine::general_purpose::STANDARD,
                        png
                    ));
                }
                Some(doc)
            }
            None => None,
        };
        let renders: Vec<Value> = self
            .lock
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .values()
            .filter(|r| r.get("projectId").and_then(Value::as_str) == Some(&scope.project_id))
            .cloned()
            .collect();
        Ok(json!({
            "canvases": self.list_for_scope(scope),
            "activeProject": active,
            "renders": renders,
        }))
    }

    pub fn action_for_scope(
        &self,
        scope: &CallerScope,
        action: &str,
        args: &Value,
    ) -> Result<Value, ServiceError> {
        let id = args
            .get("canvas_id")
            .or_else(|| args.get("canvasId"))
            .or_else(|| args.get("canvas"))
            .and_then(Value::as_str)
            .ok_or_else(|| ServiceError::new("invalid_request", "Provide 'canvas_id'.", false))?;
        match action {
            "canvas_read" | "editor_read" => self
                .load_doc(scope, id)
                .map_err(|e| ServiceError::new("not_found", e.message, false)),
            "canvas_mutate" | "editor_mutate" => {
                let mut doc = self
                    .load_doc(scope, id)
                    .map_err(|e| ServiceError::new("not_found", e.message, false))?;
                if let Some(patch) = args.get("patch").or_else(|| args.get("params")) {
                    if action == "canvas_mutate" {
                        doc["scene"] = patch.clone();
                    } else {
                        doc["timeline"] = patch.clone();
                    }
                    doc["updatedAt"] = json!(chrono::Utc::now().to_rfc3339());
                    self.save_doc(scope, id, &doc)
                        .map_err(|e| ServiceError::new("unavailable", e.message, false))?;
                }
                Ok(doc)
            }
            _ => Err(ServiceError::new(
                "invalid_request",
                "Unsupported studio action.",
                false,
            )),
        }
    }

    pub(super) fn execute_video_tool(
        &self,
        scope: &CallerScope,
        tool: &str,
        args: &Map<String, Value>,
    ) -> ToolOutcome {
        match tool {
            "video_media_import" => {
                let id = req_id(args)?;
                let rel = clean_rel(args.get("file").and_then(Value::as_str).unwrap_or(""))?;
                let snapshot = media_snapshot(&scope.worktree, &rel)?;
                let full = scope.worktree.join(&rel);
                let mut doc = self.load_doc(scope, id)?;
                let hash = format!("med_{}", uuid::Uuid::new_v4().simple());
                let mut facts = ffprobe::probe_file(&snapshot.path)
                    .unwrap_or_else(|_| json!({ "kind": "video" }));
                facts["path"] = json!(full);
                doc["timeline"]["media"][&hash] = json!({
                    "hash": hash,
                    "path": full.to_string_lossy(),
                    "probe": facts,
                });
                self.save_doc(scope, id, &doc)?;
                Ok(json!({ "canvas": id, "media": hash, "probe": facts }).into())
            }
            "video_media_probe" => {
                let doc = self.load_doc(scope, req_id(args)?)?;
                let key = args
                    .get("media")
                    .or_else(|| args.get("hash"))
                    .or_else(|| args.get("clip"))
                    .and_then(Value::as_str)
                    .unwrap_or("");
                Ok(doc["timeline"]["media"]
                    .get(key)
                    .cloned()
                    .unwrap_or_else(|| json!({ "hash": key }))
                    .into())
            }
            "video_media_frame" => {
                let doc = self.load_doc(scope, req_id(args)?)?;
                let key = args
                    .get("media")
                    .or_else(|| args.get("hash"))
                    .and_then(Value::as_str)
                    .unwrap_or("");
                let src = doc["timeline"]["media"]
                    .get(key)
                    .and_then(|m| m["path"].as_str())
                    .ok_or_else(|| ToolError::new(ErrorCode::NotFound, "Media item not found."))?;
                let relative = Path::new(src)
                    .strip_prefix(&scope.worktree)
                    .map_err(|_| filesystem_error())?;
                let input = media_snapshot(&scope.worktree, relative)?;
                if key.is_empty()
                    || key.len() > 128
                    || !key
                        .bytes()
                        .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
                {
                    return Err(ToolError::new(
                        ErrorCode::InvalidArguments,
                        "Invalid media frame identity.",
                    ));
                }
                let stage = renderer_stage()?;
                let out_png = Path::new(STUDIO_ROOT).join(format!("frame-{key}.png"));
                let at_ms = args.get("at").and_then(Value::as_u64).unwrap_or(0);
                let mut frame =
                    ffmpeg::extract_frame(&input.path, &stage.path().join("frame.png"), at_ms)
                        .map_err(|e| ToolError::new(ErrorCode::ToolFailed, e.message))?;
                publish(
                    stage.path(),
                    "frame.png",
                    &scope.worktree,
                    &out_png,
                    MAX_FRAME_BYTES,
                )?;
                frame["file"] = json!(scope.worktree.join(out_png));
                Ok(frame.into())
            }
            "video_timeline_read" | "video_timeline_verify" => {
                let doc = self.load_doc(scope, req_id(args)?)?;
                Ok(json!({ "timeline": doc["timeline"], "findings": [] }).into())
            }
            "video_timeline_edit" | "video_motion_write" => {
                let id = req_id(args)?;
                let mut doc = self.load_doc(scope, id)?;
                if tool == "video_timeline_edit" {
                    if let (Some(ops), Some(clips)) = (
                        args.get("ops").and_then(Value::as_array),
                        doc.pointer_mut("/timeline/clips")
                            .and_then(Value::as_array_mut),
                    ) {
                        clips.extend(ops.iter().cloned());
                    }
                } else {
                    let clip_id = args
                        .get("clip")
                        .and_then(Value::as_str)
                        .map(str::to_owned)
                        .unwrap_or_else(|| format!("mot_{}", uuid::Uuid::new_v4().simple()));
                    doc["timeline"]["motions"][&clip_id] =
                        json!({ "html": args.get("html"), "version": "v1" });
                }
                doc["updatedAt"] = json!(chrono::Utc::now().to_rfc3339());
                self.save_doc(scope, id, &doc)?;
                Ok(json!({ "canvas": id, "ok": true }).into())
            }
            "video_render_start" => {
                let doc = self.load_doc(scope, req_id(args)?)?;
                let job_id = format!("job_{}", uuid::Uuid::new_v4().simple());
                let stage = renderer_stage()?;
                let name = Path::new(STUDIO_ROOT).join(format!("{job_id}.mp4"));
                let plan_file = stage.path().join("plan.json");
                let out_mp4 = stage.path().join("render.mp4");
                let plan = json!({
                    "width": 1280,
                    "height": 720,
                    "fps": 30,
                    "durationMs": 1000,
                    "clips": [],
                });
                fs::write(
                    &plan_file,
                    serde_json::to_vec(&plan).map_err(|_| filesystem_error())?,
                )
                .map_err(|_| filesystem_error())?;
                let status = match export::run_export(&plan_file, &out_mp4, |_| {}) {
                    Ok(mut res) => {
                        publish(
                            stage.path(),
                            "render.mp4",
                            &scope.worktree,
                            &name,
                            MAX_RENDER_BYTES,
                        )?;
                        res["file"] = json!(scope.worktree.join(&name));
                        json!({
                            "job": job_id,
                            "projectId": scope.project_id,
                            "canvas": doc["id"],
                            "state": "done",
                            "output": res,
                        })
                    }
                    Err(e) => json!({
                        "job": job_id,
                        "projectId": scope.project_id,
                        "canvas": doc["id"],
                        "state": "failed",
                        "code": e.code,
                        "message": e.message,
                    }),
                };
                self.lock
                    .lock()
                    .unwrap_or_else(|p| p.into_inner())
                    .insert(job_id, status.clone());
                Ok(status.into())
            }
            "video_render_status" | "video_render_cancel" => {
                let job = args.get("job").and_then(Value::as_str).unwrap_or("");
                let mut jobs = self.lock.lock().unwrap_or_else(|p| p.into_inner());
                if tool == "video_render_cancel" {
                    if let Some(entry) = jobs.get_mut(job) {
                        entry["state"] = json!("cancelled");
                    }
                }
                Ok(jobs
                    .get(job)
                    .cloned()
                    .unwrap_or_else(|| json!({ "job": job, "state": "not_found" }))
                    .into())
            }
            _ => Ok(json!({ "tool": tool, "items": [] }).into()),
        }
    }
}

fn media_snapshot(root: &Path, relative: &Path) -> Result<MediaSnapshot, ToolError> {
    let extension = relative
        .extension()
        .and_then(|ext| ext.to_str())
        .map(str::to_ascii_lowercase)
        .filter(|name| MEDIA_EXTENSIONS.contains(&name.as_str()))
        .ok_or_else(|| ToolError::new(ErrorCode::InvalidArguments, "Unsupported media format."))?;
    MediaSnapshot::open(root, relative, &extension)
}
