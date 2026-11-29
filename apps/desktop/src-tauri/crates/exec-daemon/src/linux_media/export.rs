//! Timeline MP4 export composition (`execd media export`).

#[path = "export_filter.rs"]
mod filter;

use std::fs;
use std::path::Path;
use std::time::Duration;

use serde::Deserialize;
use serde_json::{json, Value};

pub use self::filter::parse_ebur128_stderr;
use self::filter::{build_filtergraph, measure_loudness};
use super::{resolve_bin, run_bounded, MediaError};

const EXPORT_TIMEOUT: Duration = Duration::from_secs(1800);
const MAX_PLAN_BYTES: usize = 4 * 1024 * 1024;

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportPlan {
    #[serde(default = "default_width")]
    pub width: u32,
    #[serde(default = "default_height")]
    pub height: u32,
    #[serde(default = "default_fps")]
    pub fps: u32,
    #[serde(default, alias = "duration_ms")]
    pub duration_ms: Option<u64>,
    #[serde(default)]
    pub clips: Vec<ExportClip>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportClip {
    pub path: String,
    #[serde(default = "default_kind")]
    pub kind: String,
    #[serde(default, alias = "start_ms")]
    pub start_ms: u64,
    #[serde(default = "default_clip_dur", alias = "duration_ms")]
    pub duration_ms: u64,
    #[serde(default, alias = "trim_start_ms")]
    pub trim_start_ms: u64,
    #[serde(default, alias = "gain_db")]
    pub gain_db: f64,
    #[serde(default)]
    pub has_audio: Option<bool>,
}

fn default_width() -> u32 {
    1920
}
fn default_height() -> u32 {
    1080
}
fn default_fps() -> u32 {
    30
}
fn default_kind() -> String {
    "video".to_owned()
}
fn default_clip_dur() -> u64 {
    1000
}

pub fn run_export(
    plan_path: &Path,
    output_path: &Path,
    mut emit_line: impl FnMut(String),
) -> Result<Value, MediaError> {
    let plan_meta = plan_path
        .symlink_metadata()
        .map_err(|_| MediaError::invalid("Export plan file does not exist."))?;
    if !plan_meta.is_file() || plan_meta.len() as usize > MAX_PLAN_BYTES {
        return Err(MediaError::invalid(
            "Export plan file is unreadable or too large.",
        ));
    }
    let raw =
        fs::read(plan_path).map_err(|_| MediaError::invalid("Could not read export plan file."))?;
    let plan: ExportPlan = serde_json::from_slice(&raw)
        .map_err(|_| MediaError::invalid("Export plan JSON is invalid."))?;
    if !(240..=3840).contains(&plan.width)
        || !(240..=3840).contains(&plan.height)
        || !(1..=120).contains(&plan.fps)
    {
        return Err(MediaError::invalid(
            "Export plan dimensions or fps are out of bounds.",
        ));
    }
    if let Some(parent) = output_path.parent().filter(|p| !p.as_os_str().is_empty()) {
        fs::create_dir_all(parent).map_err(|_| {
            MediaError::failed("io_error", "Could not create export output directory.")
        })?;
    }

    let total_ms = plan
        .duration_ms
        .unwrap_or_else(|| {
            plan.clips
                .iter()
                .map(|c| c.start_ms.saturating_add(c.duration_ms))
                .max()
                .unwrap_or(1000)
        })
        .max(100);
    let total_sec = (total_ms as f64) / 1000.0;
    let black = format!(
        "color=c=black:s={}x{}:r={}:d={total_sec:.3}",
        plan.width, plan.height, plan.fps
    );
    let silence = format!("anullsrc=r=48000:cl=stereo:d={total_sec:.3}");
    let mut args: Vec<String> = [
        "-y", "-nostdin", "-f", "lavfi", "-i", &black, "-f", "lavfi", "-i", &silence,
    ]
    .into_iter()
    .map(str::to_owned)
    .collect();

    for clip in &plan.clips {
        if clip.path.trim().is_empty() || clip.path.contains('\0') {
            return Err(MediaError::invalid("Export clip path is invalid."));
        }
        if !Path::new(&clip.path).is_file() {
            return Err(MediaError::failed(
                "corrupt_media",
                "Export clip source file is missing.",
            ));
        }
        args.push("-i".to_owned());
        args.push(clip.path.clone());
    }

    let filter = build_filtergraph(&plan);
    emit_line(json!({ "event": "progress", "phase": "encode", "pct": 10 }).to_string());
    let bin = resolve_bin("EXEC_FFMPEG_BIN", &["ffmpeg"])?;
    let dur_arg = format!("{total_sec:.3}");
    for tok in [
        "-filter_complex",
        filter.as_str(),
        "-map",
        "[vout]",
        "-map",
        "[aout]",
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "20",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-b:a",
        "192k",
        "-movflags",
        "+faststart",
        "-t",
        dur_arg.as_str(),
    ] {
        args.push(tok.to_owned());
    }
    args.push(output_path.to_string_lossy().into_owned());

    let encode = run_bounded(&bin, &args, EXPORT_TIMEOUT, 256 * 1024)?;
    if encode.status != 0 {
        return Err(MediaError::failed(
            "export_failed",
            "ffmpeg timeline export failed.",
        ));
    }
    emit_line(json!({ "event": "progress", "phase": "verify", "pct": 99 }).to_string());
    let out_meta = output_path
        .symlink_metadata()
        .map_err(|_| MediaError::failed("export_failed", "Export MP4 output was not created."))?;
    if !out_meta.is_file() || out_meta.len() == 0 {
        return Err(MediaError::failed(
            "export_failed",
            "Export MP4 output was empty.",
        ));
    }

    let loudness = measure_loudness(&bin, output_path);
    Ok(json!({
        "ok": true,
        "file": output_path.to_string_lossy(),
        "bytes": out_meta.len(),
        "durationMs": total_ms,
        "loudness": loudness,
    }))
}
