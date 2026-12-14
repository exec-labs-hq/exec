use std::collections::BTreeMap;
use std::fs;
use std::path::Path;
use std::sync::{Arc, Mutex};

use base64::Engine;
use exec_domain::operation::process::ChildProcessRegistry;
use exec_domain::reliability::ServiceError;
use serde_json::{json, Value};

use super::cancel::CancelToken;
use super::precheck::OsSystemProbe;
use super::reaper::reap_stale_job_dirs;
use super::registry::JobRegistry;
use super::run::{acquire_export_slot, run_export_job};
use super::run_test_fixture::FakeAwake;
use super::run_types::{
    CapturePageInput, ClipLabelInput, ExportJobRequest, ExportRunDeps, MotionSpanInput,
    RevealMetaInput, SourceRefInput,
};
use super::state::{write_state_file, JobState, PersistedJobState};
use crate::studio::media_registry::MediaRegistry;
use crate::studio::video::helper::{resolve_helper_binary, run_helper, HelperConfig, HelperMode};
use crate::studio::video::video_tmp_root;

pub(super) const TINY_PNG_B64: &str =
    "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAADklEQVR4nGP4zwACTGQA/wH/l2u8sAAAAABJRU5ErkJggg==";

pub(super) fn write_stereo_wav(path: &Path, sample_rate: u32, duration_ms: u32) {
    let frames = (u64::from(sample_rate) * u64::from(duration_ms) / 1000) as u32;
    let channels: u16 = 2;
    let bytes_per_sample: u16 = 2;
    let data_bytes = frames * u32::from(channels) * u32::from(bytes_per_sample);
    let mut out = Vec::with_capacity(44 + data_bytes as usize);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(36 + data_bytes).to_le_bytes());
    out.extend_from_slice(b"WAVEfmt ");
    out.extend_from_slice(&16_u32.to_le_bytes());
    out.extend_from_slice(&1_u16.to_le_bytes());
    out.extend_from_slice(&channels.to_le_bytes());
    out.extend_from_slice(&sample_rate.to_le_bytes());
    let byte_rate = sample_rate * u32::from(channels) * u32::from(bytes_per_sample);
    out.extend_from_slice(&byte_rate.to_le_bytes());
    out.extend_from_slice(&(channels * bytes_per_sample).to_le_bytes());
    out.extend_from_slice(&16_u16.to_le_bytes());
    out.extend_from_slice(b"data");
    out.extend_from_slice(&data_bytes.to_le_bytes());
    for i in 0..frames {
        let phase = (f64::from(i) * 440.0 * std::f64::consts::TAU) / f64::from(sample_rate);
        let sample = (phase.sin() * 12_000.0) as i16;
        out.extend_from_slice(&sample.to_le_bytes());
        out.extend_from_slice(&sample.to_le_bytes());
    }
    fs::write(path, out).unwrap();
}

pub(super) fn build_e2e_capture_html(width: u32, height: u32, duration_sec: f64) -> String {
    format!(
        r##"<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width={width}, height={height}">
  <script src="vendor/hf-runtime.iife.js"></script>
  <script src="vendor/gsap.min.js"></script>
  <script src="vendor/exec-kit.iife.js"></script>
  <style>*{{margin:0;padding:0;box-sizing:border-box}}html,body,#root{{width:{width}px;height:{height}px;overflow:hidden;background:transparent}}</style>
</head>
<body>
  <div id="root" data-composition-id="main" data-root="true" data-start="0" data-width="{width}" data-height="{height}" data-duration="{duration_sec}">
    <div id="badge" style="position:absolute;left:24px;top:24px;padding:8px 16px;background:#2563eb;color:#ffffff;font-family:sans-serif;font-weight:700">EXEC</div>
  </div>
  <script>
    window.__timelines = window.__timelines || {{}};
    (function() {{
      var tl = gsap.timeline({{ paused: true }});
      tl.fromTo("#badge", {{ opacity: 0.2, x: 0 }}, {{ opacity: 1.0, x: 36, duration: 0.5 }}, 0);
      tl.to({{}}, {{ duration: {duration_sec} }}, 0);
      window.__timelines["main"] = tl;
    }})();
  </script>
</body>
</html>
"##
    )
}

#[tokio::test]
async fn real_exec_media_end_to_end_export_probe_viewer_handle_and_crash_reaper() {
    let _heavy_slot = crate::studio::video::helper::acquire_heavy_test_slot().await;
    let exe = resolve_helper_binary().expect("staged exec-media binary must exist");
    let raw_root = std::env::temp_dir().join(format!("exec-e2e-exp-{}", uuid::Uuid::new_v4()));
    fs::create_dir_all(&raw_root).unwrap();
    struct RootGuard(std::path::PathBuf);
    impl Drop for RootGuard {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
    let _cleanup = RootGuard(raw_root.clone());
    let root = raw_root.canonicalize().unwrap();

    let app_data = root.join("app-data");
    let media_dir = root.join("media");
    let downloads_dir = root.join("Downloads");
    for d in [&app_data, &media_dir, &downloads_dir] {
        fs::create_dir_all(d).unwrap();
    }

    // Simulate a previous kill -9 crash dir with `.part` file; startup reaper cleans it.
    let mut dead_child = std::process::Command::new("/usr/bin/true").spawn().unwrap();
    let dead_pid = dead_child.id();
    let _ = dead_child.wait();
    let crashed_dir = video_tmp_root(&app_data).join("crashed-kill9");
    fs::create_dir_all(&crashed_dir).unwrap();
    fs::write(crashed_dir.join("output.part.mp4.part"), b"PARTIAL_CRASH").unwrap();
    let mut crashed = PersistedJobState::new(
        "crashed-kill9".to_owned(),
        JobState::Encoding,
        Some(dead_pid),
    );
    crashed.owner_pid = dead_pid;
    write_state_file(&crashed_dir, &crashed).unwrap();
    let reaped = reap_stale_job_dirs(&app_data);
    assert_eq!(reaped.removed, 1);
    assert!(!crashed_dir.exists());

    let img_hash = "a".repeat(40);
    let aud_hash = "b".repeat(40);
    let png_bytes = base64::engine::general_purpose::STANDARD
        .decode(TINY_PNG_B64)
        .unwrap();
    fs::write(media_dir.join(format!("{img_hash}.png")), png_bytes).unwrap();
    write_stereo_wav(&media_dir.join(format!("{aud_hash}.wav")), 48_000, 2_000);

    let project_id = "cp_22222222-2222-2222-2222-222222222222";
    let awake = Arc::new(FakeAwake::default());
    let registry = JobRegistry::new(awake);
    let media_reg = MediaRegistry::new();
    let events = Arc::new(Mutex::new(Vec::new()));

    let mut cfg = HelperConfig::new(exe, app_data.clone());
    cfg.process_registry = ChildProcessRegistry::new();

    let req = ExportJobRequest {
        job_id: "job-real-e2e".into(),
        project_id: project_id.into(),
        project_title: "E2E Reel!".into(),
        custom_name: None,
        requested_folder: None,
        default_downloads_dir: Some(downloads_dir.clone()),
        timestamp_override: Some("20261120-1900".into()),
        plan_hash: "c".repeat(64),
        est_bytes: 1024 * 1024,
        spec: json!({
            "v": 1, "roots": [], "jobDir": "", "outDir": "", "name": "",
            "settings": {"width": 320, "height": 240, "fps": 30, "videoKbps": 1200, "audioKbps": 192, "keyframeSec": 2},
            "durationF": 60,
            "visual": [{"id": "c_img", "track": 0, "kind": "image", "path": format!("{img_hash}.png"), "startF": 0, "durF": 60, "inMs": 0, "speed": 1.0, "fit": "cover"}],
            "overlays": [{"file": "", "startF": 0, "endF": 15}],
            "audio": [{"id": "c_aud", "path": format!("{aud_hash}.wav"), "startF": 0, "durF": 60, "inMs": 0, "speed": 1.0, "points": [{"tMs": 0, "v": 0.0}, {"tMs": 200, "v": 0.9}, {"tMs": 2000, "v": 0.9}]}],
        }),
        motion_spans: vec![MotionSpanInput {
            index: 0,
            start_f: 0,
            end_f: 15,
            opaque: false,
            clip_ids: Vec::new(),
        }],
        capture_page: Some(CapturePageInput {
            html: build_e2e_capture_html(320, 240, 2.0),
            width: 320,
            height: 240,
            fps: 30,
            assets: Vec::new(),
            asset_keys: BTreeMap::new(),
            vendor_dir_override: None,
            needs_motion3d: false,
        }),
        clips: vec![
            ClipLabelInput {
                id: "c_img".into(),
                name: "Still".into(),
                hash: Some(img_hash.clone()),
                ext: Some("png".into()),
            },
            ClipLabelInput {
                id: "c_aud".into(),
                name: "Bed".into(),
                hash: Some(aud_hash.clone()),
                ext: Some("wav".into()),
            },
        ],
        media: vec![
            SourceRefInput {
                hash: img_hash,
                ext: "png".into(),
            },
            SourceRefInput {
                hash: aud_hash,
                ext: "wav".into(),
            },
        ],
        reveal_meta: Some(RevealMetaInput {
            thread_id: "th_e2e".into(),
            local_epoch: 7,
            account_epoch: 7,
        }),
    };

    let media_dir_res = media_dir.clone();
    let media_reg_hook = media_reg.clone();
    let ev_sink = events.clone();
    let probe_cfg = cfg.clone();
    let deps = ExportRunDeps {
        config: cfg,
        derive: None,
        probe: Arc::new(OsSystemProbe),
        resolve_source: Arc::new(move |hash, ext| {
            let p = media_dir_res.join(format!("{hash}.{ext}"));
            p.is_file()
                .then_some(p)
                .ok_or_else(|| ServiceError::new("not_found", "missing", false))
        }),
        on_complete: Arc::new(move |final_path| {
            let reg = media_reg_hook.clone();
            Box::pin(async move { reg.register_export_handle(project_id, 7, 7, &final_path) })
        }),
        on_event: Arc::new(move |ev| ev_sink.lock().unwrap().push(ev)),
    };

    let guard = acquire_export_slot(&registry, "job-real-e2e").unwrap();
    let snap = run_export_job(guard, req, deps).await;
    assert_eq!(snap.state, JobState::Done, "e2e failed: {:?}", snap.error);
    let out = snap.output.expect("done output");
    assert_eq!(out.file_name, "e2e-reel-20261120-1900.mp4");
    let saved_mp4 = downloads_dir.join(&out.file_name);
    assert!(saved_mp4.is_file());
    assert!(!video_tmp_root(&app_data).join("job-real-e2e").exists());

    let viewer = media_reg
        .resolve_export_handle(project_id, &out.handle, 7)
        .unwrap();
    let header = viewer.read(7, 0, 16).unwrap();
    assert_eq!(&header[4..8], b"ftyp");

    let probe_res = run_helper(
        &probe_cfg,
        "job-real-e2e-probe",
        HelperMode::Probe,
        json!({
            "v": 1, "mode": "probe",
            "roots": [downloads_dir.to_string_lossy()],
            "path": saved_mp4.to_string_lossy(),
        }),
        CancelToken::new(),
        |_| {},
    )
    .await
    .expect("exec-media probe must validate exported MP4");
    assert_eq!(
        probe_res.result.get("kind").and_then(Value::as_str),
        Some("video")
    );
    assert_eq!(
        probe_res.result.get("width").and_then(Value::as_u64),
        Some(320)
    );
    assert_eq!(
        probe_res.result.get("height").and_then(Value::as_u64),
        Some(240)
    );
    assert_eq!(
        probe_res.result.get("hasAudio").and_then(Value::as_bool),
        Some(true)
    );
    let probed_ms = probe_res
        .result
        .get("durationMs")
        .and_then(Value::as_u64)
        .unwrap_or(0);
    assert!(
        (probed_ms as i64 - 2_000).abs() <= 150,
        "unexpected durationMs={probed_ms}"
    );
}
