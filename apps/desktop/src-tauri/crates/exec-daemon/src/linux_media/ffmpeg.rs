//! `ffmpeg` proxy, poster, frame, and sprite-sheet derivations.

use std::fs;
use std::path::Path;
use std::time::Duration;

use serde_json::{json, Value};

use super::{resolve_bin, run_bounded, MediaError};

const LIGHT_TIMEOUT: Duration = Duration::from_secs(30);
const PROXY_TIMEOUT: Duration = Duration::from_secs(180);

fn verify_input_and_prepare_output(input: &Path, output: &Path) -> Result<(), MediaError> {
    let meta = input
        .symlink_metadata()
        .map_err(|_| MediaError::invalid("Media input file does not exist."))?;
    if !meta.is_file() || meta.file_type().is_symlink() {
        return Err(MediaError::invalid("Media input must be a regular file."));
    }
    if let Some(parent) = output.parent().filter(|p| !p.as_os_str().is_empty()) {
        fs::create_dir_all(parent)
            .map_err(|_| MediaError::failed("io_error", "Could not create output directory."))?;
    }
    Ok(())
}

fn verify_non_empty_file(path: &Path) -> Result<u64, MediaError> {
    let meta = path.symlink_metadata().map_err(|_| {
        MediaError::failed("encode_failed", "Expected output file was not produced.")
    })?;
    if !meta.is_file() || meta.len() == 0 {
        return Err(MediaError::failed(
            "encode_failed",
            "Produced media output was empty.",
        ));
    }
    Ok(meta.len())
}

fn format_seconds(time_ms: u64) -> String {
    format!("{:.3}", (time_ms as f64) / 1000.0)
}

pub fn transcode_proxy(input: &Path, output: &Path) -> Result<Value, MediaError> {
    verify_input_and_prepare_output(input, output)?;
    let bin = resolve_bin("EXEC_FFMPEG_BIN", &["ffmpeg"])?;
    let args = vec![
        "-y".to_owned(),
        "-nostdin".to_owned(),
        "-v".to_owned(),
        "error".to_owned(),
        "-i".to_owned(),
        input.to_string_lossy().into_owned(),
        "-vf".to_owned(),
        "scale='min(1280,iw)':-2".to_owned(),
        "-c:v".to_owned(),
        "libx264".to_owned(),
        "-preset".to_owned(),
        "veryfast".to_owned(),
        "-crf".to_owned(),
        "23".to_owned(),
        "-pix_fmt".to_owned(),
        "yuv420p".to_owned(),
        "-movflags".to_owned(),
        "+faststart".to_owned(),
        "-c:a".to_owned(),
        "aac".to_owned(),
        "-b:a".to_owned(),
        "128k".to_owned(),
        output.to_string_lossy().into_owned(),
    ];
    let res = run_bounded(&bin, &args, PROXY_TIMEOUT, 64 * 1024)?;
    if res.status != 0 {
        return Err(MediaError::failed(
            "encode_failed",
            "Proxy transcode failed.",
        ));
    }
    let bytes = verify_non_empty_file(output)?;
    Ok(json!({
        "ok": true,
        "file": output.to_string_lossy(),
        "bytes": bytes,
    }))
}

pub fn extract_poster(input: &Path, output: &Path, time_ms: u64) -> Result<Value, MediaError> {
    verify_input_and_prepare_output(input, output)?;
    let bin = resolve_bin("EXEC_FFMPEG_BIN", &["ffmpeg"])?;
    let args = vec![
        "-y".to_owned(),
        "-nostdin".to_owned(),
        "-v".to_owned(),
        "error".to_owned(),
        "-ss".to_owned(),
        format_seconds(time_ms),
        "-i".to_owned(),
        input.to_string_lossy().into_owned(),
        "-frames:v".to_owned(),
        "1".to_owned(),
        "-vf".to_owned(),
        "scale='min(1280,iw)':-2".to_owned(),
        "-q:v".to_owned(),
        "3".to_owned(),
        output.to_string_lossy().into_owned(),
    ];
    let res = run_bounded(&bin, &args, LIGHT_TIMEOUT, 64 * 1024)?;
    if res.status != 0 {
        return Err(MediaError::failed(
            "encode_failed",
            "Poster frame extraction failed.",
        ));
    }
    let bytes = verify_non_empty_file(output)?;
    Ok(json!({
        "ok": true,
        "file": output.to_string_lossy(),
        "bytes": bytes,
        "timeMs": time_ms,
    }))
}

pub fn extract_frame(input: &Path, output: &Path, time_ms: u64) -> Result<Value, MediaError> {
    verify_input_and_prepare_output(input, output)?;
    let bin = resolve_bin("EXEC_FFMPEG_BIN", &["ffmpeg"])?;
    let args = vec![
        "-y".to_owned(),
        "-nostdin".to_owned(),
        "-v".to_owned(),
        "error".to_owned(),
        "-ss".to_owned(),
        format_seconds(time_ms),
        "-protocol_whitelist".to_owned(),
        "file,pipe".to_owned(),
        "-i".to_owned(),
        input.to_string_lossy().into_owned(),
        "-frames:v".to_owned(),
        "1".to_owned(),
        "-f".to_owned(),
        "image2".to_owned(),
        output.to_string_lossy().into_owned(),
    ];
    let res = run_bounded(&bin, &args, LIGHT_TIMEOUT, 64 * 1024)?;
    if res.status != 0 {
        return Err(MediaError::failed(
            "encode_failed",
            "PNG frame extraction failed.",
        ));
    }
    let bytes = verify_non_empty_file(output)?;
    Ok(json!({
        "ok": true,
        "file": output.to_string_lossy(),
        "bytes": bytes,
        "timeMs": time_ms,
    }))
}

pub fn generate_sprites(
    input: &Path,
    output_dir: &Path,
    interval_ms: u64,
) -> Result<Value, MediaError> {
    let meta = input
        .symlink_metadata()
        .map_err(|_| MediaError::invalid("Media input file does not exist."))?;
    if !meta.is_file() || meta.file_type().is_symlink() {
        return Err(MediaError::invalid("Media input must be a regular file."));
    }
    let step_ms = interval_ms.clamp(100, 60_000);
    fs::create_dir_all(output_dir)
        .map_err(|_| MediaError::failed("io_error", "Could not create sprites directory."))?;

    let sheet_path = output_dir.join("sprites-0.jpg");
    let manifest_path = output_dir.join("sprites.json");
    let bin = resolve_bin("EXEC_FFMPEG_BIN", &["ffmpeg"])?;
    let filter = format!(
        "fps=1000/{step_ms},scale=160:90:force_original_aspect_ratio=decrease,pad=160:90:(ow-iw)/2:(oh-ih)/2,tile=5x5"
    );
    let args = vec![
        "-y".to_owned(),
        "-nostdin".to_owned(),
        "-v".to_owned(),
        "error".to_owned(),
        "-i".to_owned(),
        input.to_string_lossy().into_owned(),
        "-vf".to_owned(),
        filter,
        "-frames:v".to_owned(),
        "1".to_owned(),
        "-q:v".to_owned(),
        "4".to_owned(),
        sheet_path.to_string_lossy().into_owned(),
    ];
    let res = run_bounded(&bin, &args, PROXY_TIMEOUT, 64 * 1024)?;
    if res.status != 0 {
        return Err(MediaError::failed(
            "encode_failed",
            "Sprite sheet generation failed.",
        ));
    }
    let sheet_bytes = verify_non_empty_file(&sheet_path)?;
    let manifest = json!({
        "version": 1,
        "intervalMs": step_ms,
        "tileWidth": 160,
        "tileHeight": 90,
        "columns": 5,
        "rows": 5,
        "sheets": ["sprites-0.jpg"],
    });
    let manifest_bytes = serde_json::to_vec_pretty(&manifest)
        .map_err(|_| MediaError::failed("internal", "Could not serialize sprite manifest."))?;
    fs::write(&manifest_path, manifest_bytes)
        .map_err(|_| MediaError::failed("io_error", "Could not write sprites.json manifest."))?;

    Ok(json!({
        "ok": true,
        "outputDir": output_dir.to_string_lossy(),
        "manifest": manifest_path.to_string_lossy(),
        "sheets": ["sprites-0.jpg"],
        "bytes": sheet_bytes,
    }))
}

pub fn encode_png_sequence(
    frames_dir: &Path,
    fps: u32,
    output_mp4: &Path,
) -> Result<u64, MediaError> {
    if let Some(parent) = output_mp4.parent().filter(|p| !p.as_os_str().is_empty()) {
        fs::create_dir_all(parent)
            .map_err(|_| MediaError::failed("io_error", "Could not create MP4 parent dir."))?;
    }
    let bin = resolve_bin("EXEC_FFMPEG_BIN", &["ffmpeg"])?;
    let pattern = frames_dir.join("frame-%05d.png");
    let fps_str = fps.max(1).to_string();
    let args: Vec<String> = [
        "-y",
        "-nostdin",
        "-framerate",
        &fps_str,
        "-i",
        &pattern.to_string_lossy(),
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "20",
        "-pix_fmt",
        "yuv420p",
        "-movflags",
        "+faststart",
        &output_mp4.to_string_lossy(),
    ]
    .into_iter()
    .map(str::to_owned)
    .collect();
    let res = run_bounded(&bin, &args, PROXY_TIMEOUT, 64 * 1024)?;
    if res.status != 0 {
        return Err(MediaError::failed(
            "encode_failed",
            "Failed to encode motion PNG sequence to MP4.",
        ));
    }
    verify_non_empty_file(output_mp4)
}
