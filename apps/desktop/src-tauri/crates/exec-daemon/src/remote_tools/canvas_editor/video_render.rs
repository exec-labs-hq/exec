//! Real Studio `video_motion_check`, `video_timeline_look`, and Chromium + `ffmpeg` MP4 export.

use std::fs;
use std::path::{Path, PathBuf};

use base64::Engine;
use exec_mcp_protocol::tool::{ErrorCode, ToolError, ToolImage, ToolOutcome, ToolOutput};
use serde_json::{json, Map, Value};

use super::render_fs::{publish, renderer_stage, stage_assets, stage_image, MAX_RENDER_BYTES};
use super::studio_fs::{project_relative, STUDIO_ROOT};
use super::video_media::{require_chromium_and_ffmpeg, resolve_editor_vendor_dir, VENDOR_FILES};
use super::{req_id, CanvasEditorManager};
use crate::linux_media::{chromium_capture, export, ffmpeg, ffprobe};
use crate::remote_tools::CallerScope;

const MAX_SYNC_EXPORT_FRAMES: u32 = 900;

fn stage_compiled_html(
    compiled: &Value,
    workspace: &Path,
    project: &Path,
) -> Result<(tempfile::TempDir, PathBuf, u32, u32, u32, u64), ToolError> {
    let html = compiled["html"]
        .as_str()
        .ok_or_else(|| ToolError::new(ErrorCode::Internal, "Missing compiled motion HTML."))?;
    let width = compiled["width"].as_u64().unwrap_or(1280) as u32;
    let height = compiled["height"].as_u64().unwrap_or(720) as u32;
    let fps = compiled["fps"].as_u64().unwrap_or(30).max(1) as u32;
    let duration_f = compiled["durationF"].as_u64().unwrap_or(fps as u64).max(1);

    let stage = renderer_stage()?;
    let vendor_src = resolve_editor_vendor_dir()?;
    let vendor_dst = stage.path().join("vendor");
    let assets_dst = stage.path().join("assets");
    fs::create_dir_all(&vendor_dst)
        .and_then(|()| fs::create_dir_all(&assets_dst))
        .map_err(|_| ToolError::new(ErrorCode::Internal, "Could not stage capture directories."))?;
    for f in VENDOR_FILES {
        fs::copy(vendor_src.join(f), vendor_dst.join(f))
            .map_err(|_| ToolError::new(ErrorCode::Internal, "Could not copy vendor runtime."))?;
    }
    stage_assets(compiled, workspace, project, &assets_dst)?;
    let html_path = stage.path().join("index.html");
    fs::write(&html_path, html.as_bytes())
        .map_err(|_| ToolError::new(ErrorCode::Internal, "Could not write staged HTML."))?;
    Ok((stage, html_path, width, height, fps, duration_f))
}

impl CanvasEditorManager {
    pub(super) fn execute_real_video_tool(
        &self,
        scope: &CallerScope,
        tool: &str,
        args: &Map<String, Value>,
    ) -> ToolOutcome {
        match tool {
            "video_media_import" => self.real_video_media_import(scope, args),
            "video_media_probe" | "video_media_frame" => {
                self.real_video_media_inspect(scope, tool, args)
            }
            "video_motion_check" => self.real_video_motion_check(scope, args),
            "video_timeline_look" => self.real_video_timeline_look(scope, args),
            "video_render_start" => self.real_video_render_start(scope, args),
            "video_render_status" | "video_render_cancel" => {
                self.execute_video_tool(scope, tool, args)
            }
            "video_models"
            | "video_generate"
            | "video_generate_audio"
            | "video_generation_status"
            | "video_media_transcribe" => Err(ToolError::new(
                ErrorCode::ProviderUnavailable,
                "Cloud media generation and transcription are not configured on this SSH host. Author motion graphics with video_motion_write or import worktree files with video_media_import.",
            )),
            _ => self.execute_video_tool(scope, tool, args),
        }
    }

    fn real_video_motion_check(
        &self,
        scope: &CallerScope,
        args: &Map<String, Value>,
    ) -> ToolOutcome {
        require_chromium_and_ffmpeg(true, false)?;
        let (proj_id, blob_dir) = self.ensure_real_session_open(scope, req_id(args)?)?;
        let clip_id = args.get("clip").and_then(Value::as_str).ok_or_else(|| {
            ToolError::new(
                ErrorCode::InvalidArguments,
                "'clip' is required for video_motion_check.",
            )
        })?;
        let compiled = self.studio_host.call(
            "timeline.compile_capture",
            json!({ "projectId": proj_id, "clipId": clip_id }),
            Some(&blob_dir),
        )?;
        let project = project_relative(&proj_id)?;
        let (stage, html_path, w, h, fps, dur_f) =
            stage_compiled_html(&compiled, &scope.worktree, &project)?;
        let check = chromium_capture::run_check(&html_path, w, h, fps)
            .map_err(|e| ToolError::new(ErrorCode::ToolFailed, e.message))?;
        let mid_s = ((dur_f / 2) as f64) / (fps as f64);
        let cw = w.min(960);
        let ch = (h * cw / w.max(1)).max(16);
        let shots = chromium_capture::run_capture_times(
            &html_path,
            &stage.path().join("shots"),
            &[mid_s],
            cw,
            ch,
            Some("#000000"),
        )
        .map_err(|e| ToolError::new(ErrorCode::ToolFailed, e.message))?;
        let image = shots
            .first()
            .and_then(|path| stage_image(stage.path(), path))
            .map(|b| ToolImage {
                mime_type: "image/png".to_owned(),
                data: base64::engine::general_purpose::STANDARD.encode(b),
            });
        Ok(ToolOutput {
            value: json!({
                "canvas": proj_id, "clip": clip_id, "valid": check["valid"],
                "findings": check["findings"], "staticFindings": compiled["staticFindings"],
                "fps": fps, "durationF": dur_f,
            }),
            image,
        })
    }

    fn real_video_timeline_look(
        &self,
        scope: &CallerScope,
        args: &Map<String, Value>,
    ) -> ToolOutcome {
        require_chromium_and_ffmpeg(true, false)?;
        let (proj_id, blob_dir) = self.ensure_real_session_open(scope, req_id(args)?)?;
        let raw_times = args
            .get("times")
            .and_then(Value::as_array)
            .filter(|a| !a.is_empty() && a.len() <= 6)
            .ok_or_else(|| {
                ToolError::new(
                    ErrorCode::InvalidArguments,
                    "Provide 1..=6 'times' in seconds.",
                )
            })?;
        let compiled = self.studio_host.call(
            "timeline.compile_look",
            json!({ "projectId": proj_id }),
            Some(&blob_dir),
        )?;
        let project = project_relative(&proj_id)?;
        let (stage, html_path, w, h, fps, dur_f) =
            stage_compiled_html(&compiled, &scope.worktree, &project)?;
        let lw = args
            .get("width")
            .and_then(Value::as_u64)
            .unwrap_or(640)
            .clamp(64, 960) as u32;
        let lh = (h * lw / w.max(1)).max(16);
        if lw != w || lh != h {
            let sx = (lw as f64) / (w.max(1) as f64);
            let sy = (lh as f64) / (h.max(1) as f64);
            if let Ok(raw) = fs::read_to_string(&html_path) {
                let scaled = raw.replace(
                    "</head>",
                    &format!("<style>#root{{transform:scale({sx:.6},{sy:.6});transform-origin:0 0;}}</style></head>"),
                );
                let _ = fs::write(&html_path, scaled.as_bytes());
            }
        }
        let max_s = (dur_f.saturating_sub(1) as f64) / (fps as f64);
        let times: Vec<f64> = raw_times
            .iter()
            .map(|v| v.as_f64().unwrap_or(0.0).clamp(0.0, max_s))
            .collect();
        let shots = chromium_capture::run_capture_times(
            &html_path,
            &stage.path().join("look"),
            &times,
            lw,
            lh,
            Some("#000000"),
        )
        .map_err(|e| ToolError::new(ErrorCode::ToolFailed, e.message))?;
        let first_png = shots
            .first()
            .and_then(|path| stage_image(stage.path(), path))
            .ok_or_else(|| ToolError::new(ErrorCode::ToolFailed, "No timeline frame captured."))?;
        Ok(ToolOutput {
            value: json!({
                "canvas": proj_id, "times": times, "durationF": dur_f, "fps": fps,
                "width": lw, "height": lh, "frameCount": shots.len(),
            }),
            image: Some(ToolImage {
                mime_type: "image/png".to_owned(),
                data: base64::engine::general_purpose::STANDARD.encode(first_png),
            }),
        })
    }

    fn real_video_render_start(
        &self,
        scope: &CallerScope,
        args: &Map<String, Value>,
    ) -> ToolOutcome {
        require_chromium_and_ffmpeg(true, true)?;
        let (proj_id, blob_dir) = self.ensure_real_session_open(scope, req_id(args)?)?;
        let mut plan_args =
            json!({ "projectId": proj_id, "mode": "start", "callerActor": "agent:mcp:remote" });
        for k in ["size", "fps", "quality"] {
            if let Some(v) = args.get(k) {
                plan_args[k] = v.clone();
            }
        }
        let _export_plan =
            self.studio_host
                .call("timeline.export_plan", plan_args, Some(&blob_dir))?;
        let compiled = self.studio_host.call(
            "timeline.compile_look",
            json!({ "projectId": proj_id }),
            Some(&blob_dir),
        )?;
        let project = project_relative(&proj_id)?;
        let (stage, html_path, w, h, fps, dur_f) =
            stage_compiled_html(&compiled, &scope.worktree, &project)?;
        let frames = (dur_f as u32).clamp(1, MAX_SYNC_EXPORT_FRAMES);
        let frames_dir = stage.path().join("frames");
        chromium_capture::run_capture(&html_path, &frames_dir, fps, frames, w, h)
            .map_err(|e| ToolError::new(ErrorCode::ToolFailed, e.message))?;

        let job_id = format!("job_{}", uuid::Uuid::new_v4().simple());
        let visual_mp4 = stage.path().join("visual.mp4");
        ffmpeg::encode_png_sequence(&frames_dir, fps, &visual_mp4)
            .map_err(|e| ToolError::new(ErrorCode::ToolFailed, e.message))?;

        let relative_mp4 = Path::new(STUDIO_ROOT)
            .join("renders")
            .join(format!("{job_id}.mp4"));
        let out_mp4 = scope.worktree.join(&relative_mp4);
        let staged_mp4 = stage.path().join("muxed.mp4");
        let dur_ms = (((frames as u64) * 1000) / (fps as u64)).max(100);
        let mux_plan = stage.path().join("mux-plan.json");
        let plan_json = json!({
            "width": w, "height": h, "fps": fps, "durationMs": dur_ms,
            "clips": [{
                "path": visual_mp4.to_string_lossy(),
                "kind": "video", "startMs": 0, "durationMs": dur_ms, "hasAudio": false,
            }],
        });
        fs::write(
            &mux_plan,
            serde_json::to_vec(&plan_json).unwrap_or_default(),
        )
        .map_err(|_| ToolError::new(ErrorCode::Internal, "Could not write mux plan."))?;
        export::run_export(&mux_plan, &staged_mp4, |_| {})
            .map_err(|e| ToolError::new(ErrorCode::ToolFailed, e.message))?;
        let probe = ffprobe::probe_file(&staged_mp4)
            .map_err(|e| ToolError::new(ErrorCode::ToolFailed, e.message))?;
        let bytes = publish(
            stage.path(),
            "muxed.mp4",
            &scope.worktree,
            &relative_mp4,
            MAX_RENDER_BYTES,
        )?;
        let status = json!({
            "job": job_id, "projectId": scope.project_id, "canvas": proj_id, "state": "done",
            "output": {
                "path": out_mp4.to_string_lossy(),
                "relativePath": format!(".exec/studio/renders/{job_id}.mp4"),
                "bytes": bytes,
                "durationMs": probe["durationMs"], "width": probe["width"],
                "height": probe["height"], "fps": probe["fps"], "probe": probe,
            },
        });
        let cache_path = format!("{job_id}.mp4");
        if publish(
            stage.path(),
            "muxed.mp4",
            &self.storage_root,
            Path::new(&cache_path),
            MAX_RENDER_BYTES,
        )
        .is_err()
        {
            tracing::warn!(target: "studio", code = "render_cache_write_failed", "Could not store the render preview");
        }
        self.lock
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .insert(job_id, status.clone());
        self.touch_doc_timestamp(scope, &proj_id);
        Ok(status.into())
    }
}
