//! `ffprobe` media inspection (`execd media probe --input <path>`).

use std::path::Path;
use std::time::Duration;

use serde_json::{json, Value};

use super::{resolve_bin, run_bounded, MediaError};

const PROBE_TIMEOUT: Duration = Duration::from_secs(15);
const PROBE_MAX_STDOUT: usize = 2 * 1024 * 1024;

pub fn probe_file(input: &Path) -> Result<Value, MediaError> {
    let meta = input
        .symlink_metadata()
        .map_err(|_| MediaError::invalid("Media input file does not exist."))?;
    if !meta.is_file() || meta.file_type().is_symlink() {
        return Err(MediaError::invalid("Media input must be a regular file."));
    }
    let bin = resolve_bin("EXEC_FFPROBE_BIN", &["ffprobe"])?;
    let args = vec![
        "-v".to_owned(),
        "quiet".to_owned(),
        "-print_format".to_owned(),
        "json".to_owned(),
        "-show_format".to_owned(),
        "-show_streams".to_owned(),
        "-protocol_whitelist".to_owned(),
        "file,pipe".to_owned(),
        input.to_string_lossy().into_owned(),
    ];
    let out = run_bounded(&bin, &args, PROBE_TIMEOUT, PROBE_MAX_STDOUT)?;
    if out.status != 0 {
        return Err(MediaError::failed(
            "corrupt_media",
            "ffprobe could not inspect the media file.",
        ));
    }
    let raw: Value = serde_json::from_slice(&out.stdout)
        .map_err(|_| MediaError::failed("corrupt_media", "ffprobe returned invalid JSON."))?;
    parse_ffprobe_json(&raw, meta.len())
}

pub fn parse_ffprobe_json(raw: &Value, file_bytes: u64) -> Result<Value, MediaError> {
    let streams = raw
        .get("streams")
        .and_then(Value::as_array)
        .ok_or_else(|| MediaError::failed("corrupt_media", "Media file contained no streams."))?;
    let format_obj = raw.get("format");
    let format_duration_ms = format_obj
        .and_then(|f| f.get("duration"))
        .and_then(parse_f64)
        .map(|s| (s.max(0.0) * 1000.0).round() as u64);
    let bitrate_kbps = format_obj
        .and_then(|f| f.get("bit_rate"))
        .and_then(parse_f64)
        .map(|bps| (bps.max(0.0) / 1000.0).round() as u64)
        .filter(|v| *v > 0);

    let mut tracks = Vec::with_capacity(streams.len());
    let mut video_stream: Option<&Value> = None;
    let mut audio_stream: Option<&Value> = None;
    let mut max_stream_duration_ms = 0u64;

    for (idx, stream) in streams.iter().enumerate() {
        let codec_type = stream
            .get("codec_type")
            .and_then(Value::as_str)
            .unwrap_or("");
        let codec_name = stream
            .get("codec_name")
            .and_then(Value::as_str)
            .unwrap_or("unknown");
        let dur_ms = stream
            .get("duration")
            .and_then(parse_f64)
            .map(|s| (s.max(0.0) * 1000.0).round() as u64)
            .or(format_duration_ms)
            .unwrap_or(0);
        max_stream_duration_ms = max_stream_duration_ms.max(dur_ms);

        match codec_type {
            "video" => {
                if video_stream.is_none() {
                    video_stream = Some(stream);
                }
                let width = stream.get("width").and_then(Value::as_u64).unwrap_or(0);
                let height = stream.get("height").and_then(Value::as_u64).unwrap_or(0);
                let (fps, _) = parse_stream_fps(stream);
                tracks.push(json!({
                    "index": stream.get("index").and_then(Value::as_u64).unwrap_or(idx as u64),
                    "kind": "video",
                    "codec": codec_name,
                    "durationMs": dur_ms,
                    "width": width,
                    "height": height,
                    "fps": fps,
                }));
            }
            "audio" => {
                if audio_stream.is_none() {
                    audio_stream = Some(stream);
                }
                let channels = stream.get("channels").and_then(Value::as_u64).unwrap_or(0);
                let sample_rate = stream.get("sample_rate").and_then(parse_u64).unwrap_or(0);
                tracks.push(json!({
                    "index": stream.get("index").and_then(Value::as_u64).unwrap_or(idx as u64),
                    "kind": "audio",
                    "codec": codec_name,
                    "durationMs": dur_ms,
                    "channels": channels,
                    "sampleRate": sample_rate,
                }));
            }
            _ => {}
        }
    }

    if video_stream.is_none() && audio_stream.is_none() {
        return Err(MediaError::failed(
            "corrupt_media",
            "Media file contained neither audio nor video tracks.",
        ));
    }

    let duration_ms = format_duration_ms.unwrap_or(max_stream_duration_ms);
    let vcodec = video_stream
        .and_then(|s| s.get("codec_name"))
        .and_then(Value::as_str)
        .map(str::to_owned);
    let acodec = audio_stream
        .and_then(|s| s.get("codec_name"))
        .and_then(Value::as_str)
        .map(str::to_owned);
    let width = video_stream
        .and_then(|s| s.get("width"))
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let height = video_stream
        .and_then(|s| s.get("height"))
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let rotation = video_stream.map(parse_rotation).unwrap_or(0);
    let (fps, vfr) = video_stream.map(parse_stream_fps).unwrap_or((None, false));
    let channels = audio_stream
        .and_then(|s| s.get("channels"))
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let sample_rate = audio_stream
        .and_then(|s| s.get("sample_rate"))
        .and_then(parse_u64)
        .unwrap_or(0);

    let is_still_image = video_stream.is_some()
        && audio_stream.is_none()
        && matches!(
            vcodec.as_deref(),
            Some("png" | "mjpeg" | "webp" | "gif" | "bmp")
        )
        && duration_ms <= 40;

    let kind = if is_still_image {
        "image"
    } else if video_stream.is_some() {
        "video"
    } else {
        "audio"
    };
    let primary_codec = vcodec
        .clone()
        .or_else(|| acodec.clone())
        .unwrap_or_default();

    Ok(json!({
        "ok": true,
        "kind": kind,
        "durationMs": if is_still_image { 0 } else { duration_ms },
        "width": width,
        "height": height,
        "rotation": rotation,
        "fps": if is_still_image { None } else { fps },
        "vfr": vfr,
        "codec": primary_codec,
        "vcodec": vcodec,
        "acodec": acodec,
        "hasVideo": video_stream.is_some(),
        "hasAudio": audio_stream.is_some(),
        "channels": channels,
        "sampleRate": sample_rate,
        "bitrateKbps": bitrate_kbps,
        "bytes": file_bytes,
        "tracks": tracks,
    }))
}

fn parse_f64(value: &Value) -> Option<f64> {
    value
        .as_f64()
        .or_else(|| value.as_str().and_then(|s| s.parse::<f64>().ok()))
        .filter(|v| v.is_finite())
}

fn parse_u64(value: &Value) -> Option<u64> {
    value
        .as_u64()
        .or_else(|| value.as_str().and_then(|s| s.parse::<u64>().ok()))
}

fn parse_rational(raw: &str) -> Option<f64> {
    let (num_s, den_s) = raw.split_once('/')?;
    let num = num_s.parse::<f64>().ok()?;
    let den = den_s.parse::<f64>().ok()?;
    if den <= 0.0 || num <= 0.0 {
        return None;
    }
    let val = num / den;
    (val.is_finite() && val <= 1000.0).then_some((val * 1000.0).round() / 1000.0)
}

fn parse_stream_fps(stream: &Value) -> (Option<f64>, bool) {
    let avg = stream
        .get("avg_frame_rate")
        .and_then(Value::as_str)
        .and_then(parse_rational);
    let real = stream
        .get("r_frame_rate")
        .and_then(Value::as_str)
        .and_then(parse_rational);
    let vfr = match (avg, real) {
        (Some(a), Some(r)) => (a - r).abs() > 0.5,
        _ => false,
    };
    (avg.or(real), vfr)
}

fn parse_rotation(stream: &Value) -> u16 {
    let tag_rot = stream
        .pointer("/tags/rotate")
        .and_then(parse_f64)
        .map(|v| v.round() as i64);
    let side_rot = stream
        .get("side_data_list")
        .and_then(Value::as_array)
        .and_then(|items| {
            items
                .iter()
                .find_map(|item| item.get("rotation").and_then(parse_f64))
        })
        .map(|v| (-v).round() as i64);
    let deg = side_rot.or(tag_rot).unwrap_or(0).rem_euclid(360);
    match deg {
        90 | 180 | 270 => deg as u16,
        _ => 0,
    }
}
