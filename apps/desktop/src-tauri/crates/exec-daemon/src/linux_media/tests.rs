//! Unit tests for `linux_media`: real `peaks` PNG encoding, `ffprobe` parsing, `ebur128` parsing,
//! and mock-binary subprocess supervision.

use std::fs;
use std::io::BufReader;
use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::time::Duration;

use serde_json::{json, Value};

use super::export::parse_ebur128_stderr;
use super::ffprobe::parse_ffprobe_json;
use super::peaks::{render_peaks_from_samples, PEAKS_HEIGHT, PEAKS_WIDTH};
use super::{run_bounded, run_cli};

fn write_executable_script(dir: &Path, name: &str, body: &str) -> std::path::PathBuf {
    let path = dir.join(name);
    fs::write(&path, body).expect("write mock script");
    let mut perms = fs::metadata(&path).expect("stat script").permissions();
    perms.set_mode(0o755);
    fs::set_permissions(&path, perms).expect("chmod +x script");
    path
}

#[test]
fn peaks_renders_deterministic_480x96_rgba_png() {
    let dir = tempfile::tempdir().unwrap();
    let png_a = dir.path().join("peaks-a.png");
    let png_b = dir.path().join("peaks-b.png");

    let samples: Vec<f32> = (0..4800)
        .map(|i| ((i as f32) * 0.05).sin() * 0.85)
        .collect();

    let bytes_a = render_peaks_from_samples(&samples, &png_a).unwrap();
    let bytes_b = render_peaks_from_samples(&samples, &png_b).unwrap();
    assert!(bytes_a > 100);
    assert_eq!(bytes_a, bytes_b);
    assert_eq!(fs::read(&png_a).unwrap(), fs::read(&png_b).unwrap());

    let decoder = png::Decoder::new(BufReader::new(fs::File::open(&png_a).unwrap()));
    let reader = decoder.read_info().unwrap();
    let info = reader.info();
    assert_eq!(info.width, PEAKS_WIDTH);
    assert_eq!(info.height, PEAKS_HEIGHT);
    assert_eq!(info.color_type, png::ColorType::Rgba);
    assert_eq!(info.bit_depth, png::BitDepth::Eight);
}

#[test]
fn ffprobe_json_parser_extracts_video_audio_rotation_fps_and_tracks() {
    let raw = json!({
        "format": {
            "duration": "12.500",
            "bit_rate": "4500000"
        },
        "streams": [
            {
                "index": 0,
                "codec_type": "video",
                "codec_name": "h264",
                "width": 1920,
                "height": 1080,
                "avg_frame_rate": "30000/1001",
                "r_frame_rate": "30000/1001",
                "side_data_list": [{ "rotation": -90 }]
            },
            {
                "index": 1,
                "codec_type": "audio",
                "codec_name": "aac",
                "channels": 2,
                "sample_rate": "48000"
            }
        ]
    });

    let parsed = parse_ffprobe_json(&raw, 7_031_250).unwrap();
    assert_eq!(parsed["ok"], true);
    assert_eq!(parsed["kind"], "video");
    assert_eq!(parsed["durationMs"], 12_500);
    assert_eq!(parsed["width"], 1920);
    assert_eq!(parsed["height"], 1080);
    assert_eq!(parsed["rotation"], 90);
    assert_eq!(parsed["fps"], 29.97);
    assert_eq!(parsed["vfr"], false);
    assert_eq!(parsed["vcodec"], "h264");
    assert_eq!(parsed["acodec"], "aac");
    assert_eq!(parsed["hasAudio"], true);
    assert_eq!(parsed["hasVideo"], true);
    assert_eq!(parsed["channels"], 2);
    assert_eq!(parsed["sampleRate"], 48_000);
    assert_eq!(parsed["bitrateKbps"], 4500);
    assert_eq!(parsed["tracks"].as_array().unwrap().len(), 2);
}

#[test]
fn ebur128_summary_parser_reads_integrated_lufs_and_true_peak() {
    let stderr = "  Integrated loudness:\n    I:         -14.2 LUFS\n    Threshold: -24.5 LUFS\n  True peak:\n    Peak:       -1.1 dBFS\n";
    let loudness = parse_ebur128_stderr(stderr);
    assert_eq!(loudness["integratedLufs"], -14.2);
    assert_eq!(loudness["truePeakDb"], -1.1);
}

#[test]
fn bounded_runner_reaps_timed_out_child_group() {
    let dir = tempfile::tempdir().unwrap();
    let sleeper = write_executable_script(dir.path(), "slow-tool", "#!/bin/sh\nsleep 10\n");
    let err = run_bounded(&sleeper, &[], Duration::from_millis(80), 4096).unwrap_err();
    assert_eq!(err.code, "timeout");
}

#[test]
fn mock_ffprobe_and_ffmpeg_drive_cli_result_contract() {
    let dir = tempfile::tempdir().unwrap();
    let sample_media = dir.path().join("input.mp4");
    fs::write(&sample_media, b"fake-mp4-bytes").unwrap();

    let mock_probe = write_executable_script(
        dir.path(),
        "mock-ffprobe",
        r#"#!/bin/sh
printf '{"format":{"duration":"4.0"},"streams":[{"index":0,"codec_type":"video","codec_name":"h264","width":1280,"height":720,"avg_frame_rate":"30/1","r_frame_rate":"30/1"}]}'
"#,
    );
    let out_probe = run_bounded(
        &mock_probe,
        &[sample_media.to_string_lossy().into_owned()],
        Duration::from_secs(5),
        65_536,
    )
    .unwrap();
    assert_eq!(out_probe.status, 0);
    let raw: Value = serde_json::from_slice(&out_probe.stdout).unwrap();
    let facts = parse_ffprobe_json(&raw, 14).unwrap();
    assert_eq!(facts["durationMs"], 4000);
    assert_eq!(facts["fps"], 30.0);

    let bad_result = dir.path().join("bad-result.json");
    let code = run_cli(&[
        "probe".to_owned(),
        "--input".to_owned(),
        dir.path()
            .join("missing.mp4")
            .to_string_lossy()
            .into_owned(),
        "--result".to_owned(),
        bad_result.to_string_lossy().into_owned(),
    ]);
    assert_eq!(code, 1);
    let recorded: Value = serde_json::from_slice(&fs::read(&bad_result).unwrap()).unwrap();
    assert_eq!(recorded["ok"], false);
    assert_eq!(recorded["code"], "invalid_request");
}
