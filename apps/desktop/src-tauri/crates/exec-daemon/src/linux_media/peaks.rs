//! Mono PCM peak extraction via `ffmpeg` (`f32le`) and deterministic `480x96` RGBA PNG rendering.

use std::fs::{self, File};
use std::io::BufWriter;
use std::path::Path;
use std::time::Duration;

use serde_json::{json, Value};

use super::{resolve_bin, run_bounded, MediaError};

pub const PEAKS_WIDTH: u32 = 480;
pub const PEAKS_HEIGHT: u32 = 96;
const MAX_PCM_BYTES: usize = 16 * 1024 * 1024;
const PEAKS_TIMEOUT: Duration = Duration::from_secs(60);

pub fn generate_peaks(input: &Path, output_png: &Path) -> Result<Value, MediaError> {
    let meta = input
        .symlink_metadata()
        .map_err(|_| MediaError::invalid("Media input file does not exist."))?;
    if !meta.is_file() || meta.file_type().is_symlink() {
        return Err(MediaError::invalid("Media input must be a regular file."));
    }
    if let Some(parent) = output_png.parent().filter(|p| !p.as_os_str().is_empty()) {
        fs::create_dir_all(parent)
            .map_err(|_| MediaError::failed("io_error", "Could not create waveform directory."))?;
    }

    let bin = resolve_bin("EXEC_FFMPEG_BIN", &["ffmpeg"])?;
    let args = vec![
        "-nostdin".to_owned(),
        "-v".to_owned(),
        "error".to_owned(),
        "-i".to_owned(),
        input.to_string_lossy().into_owned(),
        "-vn".to_owned(),
        "-ac".to_owned(),
        "1".to_owned(),
        "-ar".to_owned(),
        "8000".to_owned(),
        "-f".to_owned(),
        "f32le".to_owned(),
        "pipe:1".to_owned(),
    ];
    let res = run_bounded(&bin, &args, PEAKS_TIMEOUT, MAX_PCM_BYTES)?;
    if res.status != 0 {
        return Err(MediaError::failed(
            "encode_failed",
            "Could not decode audio stream for waveform peaks.",
        ));
    }

    let mut samples = Vec::with_capacity(res.stdout.len() / 4);
    for &chunk in res.stdout.as_chunks::<4>().0 {
        let val = f32::from_le_bytes(chunk);
        samples.push(if val.is_finite() {
            val.clamp(-1.0, 1.0)
        } else {
            0.0
        });
    }
    let bytes = render_peaks_from_samples(&samples, output_png)?;
    Ok(json!({
        "ok": true,
        "file": output_png.to_string_lossy(),
        "width": PEAKS_WIDTH,
        "height": PEAKS_HEIGHT,
        "buckets": PEAKS_WIDTH,
        "bytes": bytes,
    }))
}

pub fn compute_peak_columns(samples: &[f32], columns: usize) -> Vec<(f32, f32)> {
    if columns == 0 {
        return Vec::new();
    }
    if samples.is_empty() {
        return vec![(0.0, 0.0); columns];
    }
    let total = samples.len();
    let mut out = Vec::with_capacity(columns);
    for col in 0..columns {
        let start = col * total / columns;
        let end = ((col + 1) * total / columns).max(start + 1).min(total);
        let mut min_v = 0.0_f32;
        let mut max_v = 0.0_f32;
        for &sample in &samples[start..end] {
            let clamped = if sample.is_finite() {
                sample.clamp(-1.0, 1.0)
            } else {
                0.0
            };
            if clamped < min_v {
                min_v = clamped;
            }
            if clamped > max_v {
                max_v = clamped;
            }
        }
        out.push((min_v, max_v));
    }
    out
}

pub fn render_peaks_from_samples(samples: &[f32], output_png: &Path) -> Result<u64, MediaError> {
    if let Some(parent) = output_png.parent().filter(|p| !p.as_os_str().is_empty()) {
        fs::create_dir_all(parent)
            .map_err(|_| MediaError::failed("io_error", "Could not create waveform directory."))?;
    }
    let width = PEAKS_WIDTH as usize;
    let height = PEAKS_HEIGHT as usize;
    let columns = compute_peak_columns(samples, width);
    let mut rgba = vec![0u8; width * height * 4];
    let mid_y = (height / 2) as isize;
    let half_h = (height / 2 - 2) as f32;

    for (x, &(min_v, max_v)) in columns.iter().enumerate() {
        let top_offset = (max_v.abs() * half_h).round() as isize;
        let bot_offset = (min_v.abs() * half_h).round() as isize;
        let y_start = (mid_y - top_offset).clamp(0, (height - 1) as isize) as usize;
        let y_end = (mid_y + bot_offset).clamp(0, (height - 1) as isize) as usize;

        for y in y_start..=y_end {
            let idx = (y * width + x) * 4;
            let dist = ((y as isize - mid_y).unsigned_abs() as f32) / half_h.max(1.0);
            let alpha = if y_start == y_end {
                110u8
            } else {
                (235.0 - dist * 75.0).clamp(120.0, 240.0) as u8
            };
            rgba[idx] = 96;
            rgba[idx + 1] = 165;
            rgba[idx + 2] = 250;
            rgba[idx + 3] = alpha;
        }
    }

    let file = File::create(output_png)
        .map_err(|_| MediaError::failed("io_error", "Could not open output waveform PNG."))?;
    let writer = BufWriter::new(file);
    let mut encoder = png::Encoder::new(writer, PEAKS_WIDTH, PEAKS_HEIGHT);
    encoder.set_color(png::ColorType::Rgba);
    encoder.set_depth(png::BitDepth::Eight);
    let mut png_writer = encoder
        .write_header()
        .map_err(|_| MediaError::failed("encode_failed", "Could not write PNG header."))?;
    png_writer
        .write_image_data(&rgba)
        .map_err(|_| MediaError::failed("encode_failed", "Could not write PNG pixel data."))?;
    png_writer
        .finish()
        .map_err(|_| MediaError::failed("encode_failed", "Could not finalize waveform PNG."))?;

    let len = output_png
        .metadata()
        .map(|m| m.len())
        .map_err(|_| MediaError::failed("io_error", "Waveform PNG was not readable."))?;
    Ok(len)
}
