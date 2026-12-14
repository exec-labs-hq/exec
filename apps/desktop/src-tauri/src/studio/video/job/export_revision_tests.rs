//! Native export of a three-scene cut before and after revising only the middle scene.
//! The rendered frames, decoded from the exported MP4, must change in the middle and nowhere else.
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use exec_domain::operation::process::ChildProcessRegistry;
use serde_json::json;

use super::cancel::CancelToken;
use super::precheck::OsSystemProbe;
use super::registry::JobRegistry;
use super::run::{acquire_export_slot, run_export_job};
use super::run_test_fixture::FakeAwake;
use super::run_types::{CapturePageInput, ExportJobRequest, ExportRunDeps, MotionSpanInput};
use super::state::JobState;
use crate::studio::media_registry::MediaRegistry;
use crate::studio::video::helper::{resolve_helper_binary, run_helper, HelperConfig, HelperMode};

const W: u32 = 320;
const H: u32 = 240;

/// Three full-frame scenes, one per second. Each colour stands for what that scene's clip renders.
fn three_scene_page(colors: [&str; 3]) -> String {
    format!(
        r##"<!DOCTYPE html><html><head><meta charset="UTF-8">
<script src="vendor/hf-runtime.iife.js"></script><script src="vendor/gsap.min.js"></script><script src="vendor/exec-kit.iife.js"></script>
<style>*{{margin:0;padding:0}}html,body,#root{{width:{W}px;height:{H}px;overflow:hidden;background:transparent}}.s{{position:absolute;inset:0;opacity:0}}</style></head>
<body><div id="root" data-composition-id="main" data-root="true" data-start="0" data-width="{W}" data-height="{H}" data-duration="3">
<div class="s" id="s1" style="background:{}"></div><div class="s" id="s2" style="background:{}"></div><div class="s" id="s3" style="background:{}"></div></div>
<script>window.__timelines = window.__timelines || {{}};
(function() {{ var tl = gsap.timeline({{ paused: true }});
tl.set("#s1", {{ opacity: 1 }}, 0); tl.set("#s1", {{ opacity: 0 }}, 1); tl.set("#s2", {{ opacity: 1 }}, 1);
tl.set("#s2", {{ opacity: 0 }}, 2); tl.set("#s3", {{ opacity: 1 }}, 2); tl.to({{}}, {{ duration: 3 }}, 0);
window.__timelines["main"] = tl; }})();</script></body></html>"##,
        colors[0], colors[1], colors[2]
    )
}

async fn export_cut(root: &Path, cfg: &HelperConfig, name: &str, colors: [&str; 3]) -> PathBuf {
    let downloads = root.join(format!("Downloads-{name}"));
    fs::create_dir_all(&downloads).unwrap();
    let project_id = "cp_33333333-3333-3333-3333-333333333333";
    let registry = JobRegistry::new(Arc::new(FakeAwake::default()));
    let media_reg = MediaRegistry::new();
    let job_id = format!("job-rev-{name}");
    let req = ExportJobRequest {
        job_id: job_id.clone(),
        project_id: project_id.into(),
        project_title: name.into(),
        custom_name: None,
        requested_folder: None,
        default_downloads_dir: Some(downloads.clone()),
        timestamp_override: Some("20261120-1900".into()),
        plan_hash: "d".repeat(64),
        est_bytes: 1024 * 1024,
        spec: json!({
            "v": 1, "roots": [], "jobDir": "", "outDir": "", "name": "",
            "settings": {"width": W, "height": H, "fps": 30, "videoKbps": 4000, "audioKbps": 128, "keyframeSec": 1},
            "durationF": 90, "visual": [], "overlays": [{"file": "", "startF": 0, "endF": 90}], "audio": [],
        }),
        motion_spans: vec![MotionSpanInput {
            index: 0,
            start_f: 0,
            end_f: 90,
            opaque: true,
            clip_ids: Vec::new(),
        }],
        capture_page: Some(CapturePageInput {
            html: three_scene_page(colors),
            width: W,
            height: H,
            fps: 30,
            assets: Vec::new(),
            asset_keys: BTreeMap::new(),
            vendor_dir_override: None,
            needs_motion3d: false,
        }),
        clips: Vec::new(),
        media: Vec::new(),
        reveal_meta: None,
    };
    let events = Arc::new(Mutex::new(Vec::new()));
    let sink = events.clone();
    let deps = ExportRunDeps {
        config: cfg.clone(),
        derive: None,
        probe: Arc::new(OsSystemProbe),
        resolve_source: Arc::new(|_, _| {
            Err(exec_domain::reliability::ServiceError::new(
                "not_found",
                "missing",
                false,
            ))
        }),
        on_complete: Arc::new(move |path| {
            let reg = media_reg.clone();
            Box::pin(async move { reg.register_export_handle(project_id, 1, 1, &path) })
        }),
        on_event: Arc::new(move |ev| sink.lock().unwrap().push(ev)),
    };
    let guard = acquire_export_slot(&registry, &job_id).unwrap();
    let snap = run_export_job(guard, req, deps).await;
    assert_eq!(
        snap.state,
        JobState::Done,
        "export {name} failed: {:?}",
        snap.error
    );
    downloads.join(snap.output.expect("output").file_name)
}

/// Decodes one frame of the exported MP4 and returns the RGB of its centre pixel.
async fn centre_pixel(
    root: &Path,
    cfg: &HelperConfig,
    mp4: &Path,
    at_ms: u64,
    tag: &str,
) -> [u8; 3] {
    let out_dir = root.join(format!("frames-{tag}"));
    fs::create_dir_all(&out_dir).unwrap();
    let png = out_dir.join("frame.png");
    run_helper(
        cfg, &format!("frame-{tag}"), HelperMode::Frame,
        json!({"v": 1, "roots": [mp4.parent().unwrap().to_string_lossy()], "outDir": out_dir.to_string_lossy(),
               "path": mp4.to_string_lossy(), "out": png.to_string_lossy(), "atMs": at_ms, "maxWidth": W}),
        CancelToken::new(), |_| {},
    ).await.expect("frame decode");
    let bmp = out_dir.join("frame.bmp");
    let status = std::process::Command::new("/usr/bin/sips")
        .args(["-s", "format", "bmp"])
        .arg(&png)
        .arg("--out")
        .arg(&bmp)
        .output()
        .expect("sips");
    assert!(status.status.success(), "sips failed");
    let bytes = fs::read(&bmp).unwrap();
    let offset = u32::from_le_bytes(bytes[10..14].try_into().unwrap()) as usize;
    let width = i32::from_le_bytes(bytes[18..22].try_into().unwrap()) as usize;
    let height = i32::from_le_bytes(bytes[22..26].try_into().unwrap()).unsigned_abs() as usize;
    let bpp = u16::from_le_bytes(bytes[28..30].try_into().unwrap()) as usize / 8;
    let stride = (width * bpp).div_ceil(4) * 4;
    let p = offset + (height / 2) * stride + (width / 2) * bpp;
    let rgb = [bytes[p + 2], bytes[p + 1], bytes[p]];
    super::pixel_evidence::keep(tag, at_ms, mp4, &png, &bmp, rgb);
    rgb
}

fn near(a: [u8; 3], b: [u8; 3]) -> bool {
    a.iter().zip(b).all(|(x, y)| x.abs_diff(y) <= 24)
}

#[tokio::test]
async fn revising_only_the_middle_scene_changes_only_the_middle_of_the_exported_cut() {
    let _heavy_slot = crate::studio::video::helper::acquire_heavy_test_slot().await;
    let exe = resolve_helper_binary().expect("staged exec-media binary must exist");
    let raw = std::env::temp_dir().join(format!("exec-e2e-rev-{}", uuid::Uuid::new_v4()));
    fs::create_dir_all(&raw).unwrap();
    struct Guard(PathBuf);
    impl Drop for Guard {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
    let _guard = Guard(raw.clone());
    let root = raw.canonicalize().unwrap();
    let app_data = root.join("app-data");
    fs::create_dir_all(&app_data).unwrap();
    let mut cfg = HelperConfig::new(exe, app_data);
    cfg.process_registry = ChildProcessRegistry::new();

    let (red, green, blue, yellow) = ("#ff0000", "#00ff00", "#0000ff", "#ffff00");
    let before = export_cut(&root, &cfg, "before", [red, green, blue]).await;
    let after = export_cut(&root, &cfg, "after", [red, yellow, blue]).await;

    // Key beats on both sides of each cut: inside scene 1, just before and after cut 1, inside 2, around cut 2, inside 3.
    let beats: [(u64, usize); 8] = [
        (400, 0),
        (950, 0),
        (1_050, 1),
        (1_500, 1),
        (1_950, 1),
        (2_050, 2),
        (2_500, 2),
        (2_900, 2),
    ];
    let expect_before = [[255, 0, 0], [0, 255, 0], [0, 0, 255]];
    let expect_after = [[255, 0, 0], [255, 255, 0], [0, 0, 255]];
    for (i, (ms, scene)) in beats.iter().enumerate() {
        let b = centre_pixel(&root, &cfg, &before, *ms, &format!("b{i}")).await;
        let a = centre_pixel(&root, &cfg, &after, *ms, &format!("a{i}")).await;
        assert!(
            near(b, expect_before[*scene]),
            "before @{ms}ms scene {scene}: {b:?}"
        );
        assert!(
            near(a, expect_after[*scene]),
            "after @{ms}ms scene {scene}: {a:?}"
        );
        // Neighbouring scenes are untouched; the middle scene is the only one that differs.
        assert_eq!(
            near(a, b),
            *scene != 1,
            "@{ms}ms scene {scene}: before {b:?} after {a:?}"
        );
    }
    let probe = |p: PathBuf| p.metadata().unwrap().len();
    assert!(probe(before) > 0 && probe(after) > 0);
}
