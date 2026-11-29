//! Real Studio `video_media_import`, `video_media_probe`, `video_media_frame`, and prerequisite checks.

use std::path::{Path, PathBuf};

use base64::Engine;
use exec_domain::fs::{pin_regular_file, scoped_write};
use exec_mcp_protocol::tool::{ErrorCode, ToolError, ToolImage, ToolOutcome, ToolOutput};
use serde_json::{json, Map, Value};

use super::schemas::clean_rel;
use super::video_snapshot::{
    io_error, not_found, MediaSnapshot, MAX_FRAME_BYTES, MEDIA_EXTENSIONS,
};
use super::{req_id, CanvasEditorManager};
use crate::linux_media::{ffmpeg, ffprobe, resolve_bin};
use crate::remote_tools::CallerScope;

pub(super) const VENDOR_FILES: [&str; 3] =
    ["hf-runtime.iife.js", "gsap.min.js", "exec-kit.iife.js"];

pub(super) fn resolve_editor_vendor_dir() -> Result<PathBuf, ToolError> {
    let mut c = Vec::new();
    if let Some(d) = std::env::var_os("EXEC_EDITOR_VENDOR_DIR") {
        c.push(PathBuf::from(d));
    }
    if let Some(s) = crate::assets::resolved_studio_resource_dir() {
        c.push(s.join("vendor"));
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(p) = exe.parent().and_then(Path::parent) {
            c.push(p.join("lib/exec-harness/studio/vendor"));
            c.push(p.join("lib/studio/vendor"));
        }
    }
    c.push(Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../../packages/editor/vendor"));
    c.into_iter()
        .find(|d| VENDOR_FILES.iter().all(|f| d.join(f).is_file()))
        .map(|d| d.canonicalize().unwrap_or(d))
        .ok_or_else(|| {
            ToolError::new(
                ErrorCode::ProviderUnavailable,
                "Editor motion runtime vendor scripts (hf-runtime, gsap, exec-kit) are missing on this host.",
            )
        })
}

pub(super) fn require_chromium_and_ffmpeg(
    need_chromium: bool,
    need_ffmpeg: bool,
) -> Result<(), ToolError> {
    if need_chromium
        && resolve_bin(
            "EXEC_CHROMIUM_BIN",
            &[
                "chromium",
                "chromium-browser",
                "google-chrome",
                "google-chrome-stable",
            ],
        )
        .is_err()
    {
        return Err(ToolError::new(
            ErrorCode::ProviderUnavailable,
            "Motion graphic capture on this Linux host requires headless Chromium. Install chromium on the host.",
        ));
    }
    if need_ffmpeg
        && (resolve_bin("EXEC_FFMPEG_BIN", &["ffmpeg"]).is_err()
            || resolve_bin("EXEC_FFPROBE_BIN", &["ffprobe"]).is_err())
    {
        return Err(ToolError::new(
            ErrorCode::ProviderUnavailable,
            "Video processing on this Linux host requires ffmpeg and ffprobe. Install ffmpeg on the host.",
        ));
    }
    Ok(())
}

impl CanvasEditorManager {
    pub(super) fn real_video_media_import(
        &self,
        scope: &CallerScope,
        args: &Map<String, Value>,
    ) -> ToolOutcome {
        require_chromium_and_ffmpeg(false, true)?;
        let (proj_id, blob_dir) = self.ensure_real_session_open(scope, req_id(args)?)?;
        let rel = clean_rel(args.get("file").and_then(Value::as_str).unwrap_or(""))?;
        let ext = rel
            .extension()
            .and_then(|e| e.to_str())
            .map(str::to_ascii_lowercase)
            .ok_or_else(|| {
                ToolError::new(
                    ErrorCode::InvalidArguments,
                    "Media file needs an extension.",
                )
            })?;
        let (kind, mime) = match ext.as_str() {
            "mp4" | "mov" | "webm" => ("video", "video/mp4"),
            "mp3" | "wav" | "m4a" | "aac" | "aiff" => ("audio", "audio/mp4"),
            "png" | "jpg" | "jpeg" | "webp" => ("image", "image/png"),
            _ => {
                return Err(ToolError::new(
                    ErrorCode::InvalidArguments,
                    "Unsupported media extension.",
                ))
            }
        };
        let input = MediaSnapshot::open(&scope.worktree, &rel, &ext)?;
        let hash = input.digest()?;
        let target = media_path(&proj_id, &hash, &ext);
        let facts = ffprobe::probe_file(&input.path)
            .map_err(|e| ToolError::new(ErrorCode::ToolFailed, e.message))?;
        input.store(&scope.worktree, &target)?;
        let mut reg = json!({
            "projectId": proj_id, "kind": kind, "hash": hash, "ext": ext, "mime": mime,
            "bytes": input.bytes, "source": "imported",
        });
        if kind != "audio" {
            reg["width"] = json!(facts["width"].as_u64().unwrap_or(1280).max(1));
            reg["height"] = json!(facts["height"].as_u64().unwrap_or(720).max(1));
        }
        if kind != "image" {
            reg["durationMs"] = json!(facts["durationMs"].as_u64().unwrap_or(1000));
            reg["hasAudio"] = json!(facts["hasAudio"].as_bool().unwrap_or(kind == "audio"));
            if let Some(fps) = facts["fps"].as_f64().filter(|v| *v > 0.0) {
                reg["fps"] = json!(fps);
            }
        }
        let _ = self
            .studio_host
            .call("media.register", reg, Some(&blob_dir))?;
        self.touch_doc_timestamp(scope, &proj_id);
        Ok(json!({
            "canvas": proj_id, "hash": hash, "media": hash, "ext": ext, "kind": kind, "probe": facts,
        })
        .into())
    }

    pub(super) fn real_video_media_inspect(
        &self,
        scope: &CallerScope,
        tool: &str,
        args: &Map<String, Value>,
    ) -> ToolOutcome {
        require_chromium_and_ffmpeg(false, true)?;
        let (proj_id, _) = self.ensure_real_session_open(scope, req_id(args)?)?;
        let key = args
            .get("hash")
            .or_else(|| args.get("media"))
            .and_then(Value::as_str)
            .unwrap_or("");
        if key.len() != 40
            || !key
                .bytes()
                .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
        {
            return Err(ToolError::new(
                ErrorCode::InvalidArguments,
                "Invalid media hash.",
            ));
        }
        let (pinned, extension) = MEDIA_EXTENSIONS
            .iter()
            .find_map(|ext| {
                pin_regular_file(&scope.worktree, &media_path(&proj_id, key, ext))
                    .map(|file| (file, *ext))
            })
            .ok_or_else(not_found)?;
        let input = MediaSnapshot::from_file(pinned, extension)?;
        if tool == "video_media_probe" {
            let probe = ffprobe::probe_file(&input.path)
                .map_err(|e| ToolError::new(ErrorCode::ToolFailed, e.message))?;
            return Ok(json!({ "canvas": proj_id, "hash": key, "probe": probe }).into());
        }
        let out_png = input.path.with_file_name("frame.png");
        let at_ms = args.get("at").and_then(Value::as_u64).unwrap_or(0);
        let mut frame = ffmpeg::extract_frame(&input.path, &out_png, at_ms)
            .map_err(|e| ToolError::new(ErrorCode::ToolFailed, e.message))?;
        let mut png = Vec::new();
        let mut output = pin_regular_file(
            out_png.parent().ok_or_else(io_error)?,
            Path::new("frame.png"),
        )
        .ok_or_else(io_error)?;
        output
            .copy_bounded(MAX_FRAME_BYTES, &mut png)
            .map_err(|_| io_error())?;
        let target = Path::new(".exec/studio").join(format!("frame-{key}.png"));
        scoped_write(&scope.worktree, &target, &png).map_err(|_| io_error())?;
        frame["file"] = json!(scope.worktree.join(target));
        Ok(ToolOutput {
            value: frame,
            image: Some(ToolImage {
                mime_type: "image/png".to_owned(),
                data: base64::engine::general_purpose::STANDARD.encode(png),
            }),
        })
    }
}

fn media_path(project_id: &str, hash: &str, extension: &str) -> PathBuf {
    Path::new(".exec/studio")
        .join(format!("{project_id}.canvas"))
        .join("media")
        .join(&hash[..2])
        .join(format!("{hash}.{extension}"))
}
