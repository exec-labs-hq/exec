//! Fixtures for the launch-film proof: scene pages, pixel sampling and the capture and decode rig.
use std::fs;
use std::path::Path;
use std::sync::Arc;

use serde_json::{json, Value};

use super::identity::Authority;
use super::video_host_e2e_tests::fixture::{job_scope, page_spec, LiveHostFixture};
use exec_domain::reliability::ServiceError;

use crate::studio::{
    media_registry::MediaRegistry,
    video::{
        commands::export_types::parse_host_start_plan,
        helper::{run_helper, HelperConfig, HelperMode},
        helper_call::{run_capture_jobs, CaptureJobItem},
        job::{
            cancel::CancelToken,
            precheck::OsSystemProbe,
            registry::JobRegistry,
            run::{acquire_export_slot, run_export_job},
            run_types::{ExportRunDeps, RevealMetaInput, SourcePathResolver},
            state::JobState,
        },
    },
};

pub(super) const SCENES: [(&str, &str, &str); 5] = [
    ("s1", "#1d4ed8", "Describe the launch"),
    ("s2", "#0f766e", "Review the storyboard"),
    ("s3", "#7c3aed", "Ask agent to revise"),
    ("s4", "#b45309", "Reopen with notes kept"),
    ("s5", "#111827", "Export the MP4"),
];
pub(super) const REVISED_BG: &str = "#f97316";
pub(super) const SCENE_F: u64 = 150;

pub(super) fn scene_html(bg: &str, headline: &str) -> String {
    format!(
        r##"<template><style>#root{{position:absolute;inset:0;background:{bg};display:grid;place-items:center}}#t{{color:#fff;font:700 36px sans-serif}}</style>
<div id="root" data-composition-id="$ID" data-width="$W" data-height="$H"><div id="t">{headline}</div></div>
<script>const tl = gsap.timeline({{ paused: true }}); tl.from('#t', {{ opacity: 0, y: 10, duration: 0.4 }}, 0); window.__timelines["$ID"] = tl;</script></template>"##
    )
}

pub(super) fn rgb(hex: &str) -> [u8; 3] {
    let n = u32::from_str_radix(&hex[1..], 16).unwrap();
    [(n >> 16) as u8, (n >> 8) as u8, n as u8]
}

/// Background samples away from the headline: top-left, bottom-right and bottom-middle.
pub(super) fn samples(png: &Path) -> [[u8; 3]; 3] {
    let bmp = png.with_extension("bmp");
    let out = std::process::Command::new("/usr/bin/sips")
        .args(["-s", "format", "bmp"])
        .arg(png)
        .arg("--out")
        .arg(&bmp)
        .output()
        .expect("sips");
    assert!(out.status.success());
    let b = fs::read(&bmp).unwrap();
    let off = u32::from_le_bytes(b[10..14].try_into().unwrap()) as usize;
    let w = i32::from_le_bytes(b[18..22].try_into().unwrap()) as usize;
    let h = i32::from_le_bytes(b[22..26].try_into().unwrap()).unsigned_abs() as usize;
    let bpp = u16::from_le_bytes(b[28..30].try_into().unwrap()) as usize / 8;
    let stride = (w * bpp).div_ceil(4) * 4;
    let at = |x: usize, y: usize| {
        let p = off + y * stride + x * bpp;
        [b[p + 2], b[p + 1], b[p]]
    };
    [
        at(w / 8, h / 8),
        at(w * 7 / 8, h * 7 / 8),
        at(w / 2, h * 9 / 10),
    ]
}

pub(super) fn near(a: [[u8; 3]; 3], want: [u8; 3]) -> bool {
    a.iter()
        .all(|p| p.iter().zip(want).all(|(x, y)| x.abs_diff(y) <= 24))
}

pub(super) fn same(a: [[u8; 3]; 3], b: [[u8; 3]; 3]) -> bool {
    a.iter()
        .zip(b)
        .all(|(p, q)| p.iter().zip(q).all(|(x, y)| x.abs_diff(y) <= 24))
}

pub(super) struct Rig<'a> {
    pub(super) fx: &'a LiveHostFixture,
    pub(super) cfg: HelperConfig,
    pub(super) jobs: Arc<JobRegistry>,
    pub(super) project_id: String,
    pub(super) seq: std::cell::Cell<u32>,
}

impl Rig<'_> {
    /// The same compile and capture path `studio_scene_still` and `video_timeline_look` use.
    pub(super) async fn reviewed_frames(&self, frames: &[u64]) -> Vec<[[u8; 3]; 3]> {
        let look = self
            .fx
            .host_call(
                "timeline.compile_look",
                json!({"projectId": self.project_id}),
            )
            .await
            .unwrap();
        let n = self.seq.get();
        self.seq.set(n + 1);
        let times: Vec<f64> = frames.iter().map(|f| *f as f64 / 30.0).collect();
        let cap = run_capture_jobs(
            &self.cfg,
            &self.jobs,
            None,
            &format!("sstill-{n}"),
            job_scope(&self.project_id, "run_proof"),
            page_spec(look["html"].as_str().unwrap()),
            vec![CaptureJobItem::Frames {
                times,
                out_dir_rel: "frames".into(),
                max_width: Some(640),
            }],
        )
        .await
        .unwrap();
        cap.frames.iter().map(|p| samples(p)).collect()
    }

    pub(super) async fn export_frame(&self, mp4: &Path, ms: u64, tag: &str) -> [[u8; 3]; 3] {
        let dir = mp4.parent().unwrap().join(format!("f-{tag}"));
        fs::create_dir_all(&dir).unwrap();
        let png = dir.join("frame.png");
        run_helper(
            &self.cfg, &format!("frame-{tag}"), HelperMode::Frame,
            json!({"v": 1, "roots": [mp4.parent().unwrap().to_string_lossy()], "outDir": dir.to_string_lossy(),
                   "path": mp4.to_string_lossy(), "out": png.to_string_lossy(), "atMs": ms, "maxWidth": 640}),
            CancelToken::new(), |_| {},
        ).await.expect("frame decode");
        samples(&png)
    }

    /// Exports the project from the host-generated start plan with the real exporter and returns the MP4.
    pub(super) async fn export_from_plan(&self, downloads: &Path) -> std::path::PathBuf {
        let no_media: SourcePathResolver =
            Arc::new(|_, _| Err(ServiceError::new("not_found", "no file media", false)));
        self.export_with_sources(downloads, no_media).await
    }

    /// Same export, resolving file media (for example a music lane) through `resolve_source`.
    pub(super) async fn export_with_sources(
        &self,
        downloads: &Path,
        resolve_source: SourcePathResolver,
    ) -> std::path::PathBuf {
        let plan = self
            .fx
            .host_call(
                "timeline.export_plan",
                json!({"projectId": self.project_id, "mode": "start", "size": "project", "fps": 30, "quality": "draft"}),
            )
            .await
            .unwrap();
        let mut req = parse_host_start_plan(
            plan,
            "exp_proof".into(),
            self.project_id.clone(),
            Some("launch-proof".into()),
            None,
            RevealMetaInput {
                thread_id: "thread-e2e".into(),
                local_epoch: 1,
                account_epoch: 1,
            },
        )
        .expect("host plan parses");
        req.default_downloads_dir = Some(downloads.to_path_buf());
        req.timestamp_override = Some("20261125-0200".into());
        let media = Arc::new(MediaRegistry::new());
        let (hook, id) = (media.clone(), self.project_id.clone());
        let snap = run_export_job(
            acquire_export_slot(&self.jobs, "exp_proof").unwrap(),
            req,
            ExportRunDeps {
                config: self.cfg.clone(),
                derive: None,
                probe: Arc::new(OsSystemProbe),
                resolve_source,
                on_complete: Arc::new(move |path| {
                    let (m, id) = (hook.clone(), id.clone());
                    Box::pin(async move { m.register_export_handle(&id, 1, 1, &path) })
                }),
                on_event: Arc::new(|_| {}),
            },
        )
        .await;
        assert_eq!(
            snap.state,
            JobState::Done,
            "export failed: {:?}",
            snap.error
        );
        downloads.join(snap.output.expect("output").file_name)
    }
}

pub(super) fn agent(base: &Authority, run: &str) -> Authority {
    Authority {
        actor: format!("agent:{run}"),
        run_id: Some(run.into()),
        ..base.clone()
    }
}

pub(super) async fn clips(fx: &LiveHostFixture, project_id: &str) -> Value {
    let t = fx
        .host_call("timeline.read", json!({"projectId": project_id}))
        .await
        .unwrap();
    t["clips"].clone()
}

pub(super) fn board(read: &Value) -> Vec<Value> {
    read["storyboard"].as_array().expect("storyboard").clone()
}
