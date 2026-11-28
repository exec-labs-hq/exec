//! Real cross-process E2E integration test for Editor MCP & export flows:
//! Rust `studio::mcp` (`strict_top_level -> route -> envelope -> shape`) <->
//! real bundled Node `packages/studio/dist/host.mjs` (`packages/editor` compiler) <->
//! real staged Swift `exec-media.app` (`WKWebView` capture/check + `AVFoundation` MP4 export).
#[path = "video_host_e2e_fixture.rs"]
pub(in crate::studio::mcp) mod fixture;

use std::sync::Arc;

use base64::Engine;
use exec_domain::reliability::ServiceError;
use serde_json::json;

use super::video_motion_check::{build_motion_check_output, build_sample_schedule};
use super::video_timeline_look::{build_timeline_look_output, clamp_look_schedule};
use crate::studio::{
    media_registry::MediaRegistry,
    video::{
        commands::export_types::{parse_host_start_plan, validate_estimate_response},
        contact_sheet::{build_contact_sheet_from_paths, MAX_CONTACT_SHEET_JPEG_BYTES},
        helper::{resolve_helper_binary, HelperConfig},
        helper_call::{run_capture_jobs, run_motion_check_job, CaptureJobItem},
        job::{
            precheck::OsSystemProbe,
            registry::JobRegistry,
            run::{acquire_export_slot, run_export_job},
            run_types::{ExportRunDeps, RevealMetaInput},
            state::JobState,
        },
        video_tmp_root,
    },
};
use fixture::{job_scope, page_spec, LiveHostFixture, NoopAwake};

const CUSTOM_MOTION_HTML: &str = r##"<template>
  <style>#root{position:absolute;inset:0;display:grid;place-items:center}.tag{color:#ffffff;font:700 40px sans-serif}</style>
  <div id="root" data-composition-id="$ID" data-width="$W" data-height="$H"><div class="tag" id="tag">Ready</div></div>
  <script>
    const tl = gsap.timeline({ paused: true });
    document.querySelector('#tag').textContent = ExecKit.param('headline', 'Ship Verified');
    tl.fromTo('#tag', { opacity: 0.25, y: 12 }, { opacity: 1, y: 0, duration: 0.4 }, 0);
    window.__timelines["$ID"] = tl;
  </script>
</template>"##;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn full_editor_mcp_and_export_flow_across_rust_studio_host_and_exec_media() {
    let fx = LiveHostFixture::spawn().await;
    let helper_exe = resolve_helper_binary().expect("staged exec-media binary must exist");
    let p = fx.open_ready_project("run_mcp_e2e").await;
    let (project_id, authority) = (&p.project_id, &p.authority);
    // 1. video_motion_blocks: real 21-block gallery from packages/editor via host.mjs
    let blocks = fx
        .mcp_host_roundtrip(
            "video_motion_blocks",
            json!({"canvas": project_id}),
            project_id,
            authority,
        )
        .await;
    let rows = blocks.value["blocks"].as_array().expect("blocks array");
    assert_eq!(rows.len(), 24);
    assert!(rows.iter().any(|b| b["id"] == "stat-countup"));
    assert!(rows
        .iter()
        .all(|b| b["id"] != "decision-tree" && b["id"] != "orbit-launch"));

    // 2. video_timeline_read (empty) + video_timeline_edit batch (settings + tracks + captions)
    let initial = fx
        .mcp_host_roundtrip(
            "video_timeline_read",
            json!({"canvas": project_id}),
            project_id,
            authority,
        )
        .await;
    assert_eq!(initial.value["tracks"].as_array().unwrap().len(), 0);

    let edited = fx
        .mcp_host_roundtrip(
            "video_timeline_edit",
            json!({
                "canvas": project_id,
                "ops": [
                    {"op": "settings", "width": 640, "height": 360, "fps": 30, "require_empty": true},
                    {"op": "track_add", "id": "t_main", "kind": "motion", "name": "Scenes"},
                    {"op": "track_add", "id": "t_overlay", "kind": "motion", "name": "Overlays"},
                    {"op": "track_add", "id": "t_cap", "kind": "caption", "name": "Captions"},
                    {"op": "place", "track": "t_cap", "start": 0, "clip": {
                        "id": "c_cap", "type": "caption", "dur": 30, "style": "karaoke", "position": "bottom",
                        "words": [{"ms": 0, "dur": 400, "text": "Exec"}, {"ms": 400, "dur": 400, "text": "ships."}]
                    }}
                ]
            }),
            project_id,
            authority,
        )
        .await;
    assert_eq!(edited.value["applied"], 5);
    assert_eq!(edited.value["duration_f"], 30);

    // 3. video_motion_write: gallery block (from_block) + custom GSAP HTML
    let block_clip = fx
        .mcp_host_roundtrip(
            "video_motion_write",
            json!({
                "canvas": project_id, "from_block": "bg-night", "params": {},
                "place": {"track": "t_main", "start": 0, "dur": 30}, "name": "Night Backdrop"
            }),
            project_id,
            authority,
        )
        .await;
    assert!(block_clip.value["findings"].as_array().unwrap().is_empty());

    let custom_clip = fx
        .mcp_host_roundtrip(
            "video_motion_write",
            json!({
                "canvas": project_id, "html": CUSTOM_MOTION_HTML,
                "params": {"headline": "Verified E2E"},
                "params_def": [{"key": "headline", "type": "text", "label": "Headline", "default": "Ship Verified"}],
                "place": {"track": "t_overlay", "start": 0, "dur": 30}, "name": "Custom Headline"
            }),
            project_id,
            authority,
        )
        .await;
    let custom_clip_id = custom_clip.value["clip"]["id"].as_str().unwrap().to_owned();
    assert!(p.project_dir.join("media").is_dir());

    // 4. video_motion_check: real host compile_capture -> real Swift exec-media WebKit check
    let capture_reply = fx
        .host_call(
            "timeline.compile_capture",
            json!({"projectId": project_id, "clipId": custom_clip_id}),
        )
        .await
        .unwrap();
    let registry = JobRegistry::new(Arc::new(NoopAwake));
    let cfg = HelperConfig::new(helper_exe, p.app_data.clone());
    let schedule = build_sample_schedule(30, 30, Some(&[0.0, 0.5]));
    let check_out = run_motion_check_job(
        &cfg,
        &registry,
        None,
        "mcheck-e2e",
        job_scope(project_id, "run_mcp_e2e"),
        page_spec(capture_reply["html"].as_str().unwrap()),
        &schedule.progress,
        &schedule.times_s,
        &schedule.labels,
    )
    .await
    .unwrap();
    let check_tool = build_motion_check_output(
        &custom_clip_id,
        30,
        &schedule,
        capture_reply["staticFindings"].as_array().unwrap().clone(),
        check_out.findings,
        check_out.sheet,
    )
    .unwrap();
    let check_jpeg = base64::engine::general_purpose::STANDARD
        .decode(&check_tool.image.unwrap().data)
        .unwrap();
    assert_eq!(&check_jpeg[..3], &[0xFF, 0xD8, 0xFF]);

    // 5. video_timeline_look: real host compile_look -> real exec-media frame capture -> contact sheet
    let look_reply = fx
        .host_call("timeline.compile_look", json!({"projectId": project_id}))
        .await
        .unwrap();
    let (clamped, labels) = clamp_look_schedule(&[0.0, 0.5], 30, 30);
    let captured = run_capture_jobs(
        &cfg,
        &registry,
        None,
        "tlook-e2e",
        job_scope(project_id, "run_mcp_e2e"),
        page_spec(look_reply["html"].as_str().unwrap()),
        vec![CaptureJobItem::Frames {
            times: clamped.clone(),
            out_dir_rel: "frames".into(),
            max_width: Some(320),
        }],
    )
    .await
    .unwrap();
    let labeled: Vec<_> = captured.frames.iter().cloned().zip(labels).collect();
    let sheet = build_contact_sheet_from_paths(&labeled, MAX_CONTACT_SHEET_JPEG_BYTES).unwrap();
    let look_tool = build_timeline_look_output(clamped, 30, sheet);
    assert_eq!(look_tool.image.unwrap().mime_type, "image/jpeg");

    // 6. Export lockout while run active -> run.end -> estimate + real MP4 export via exec-media
    let busy_err = fx.host_call("timeline.export_plan", json!({
        "projectId": project_id, "mode": "start", "callerActor": "person:e2e", "size": "project", "fps": 30, "quality": "draft"
    })).await.unwrap_err();
    assert_eq!(busy_err.code, "agent_busy");
    fx.host_call(
        "run.end",
        json!({"projectId": project_id, "runId": "run_mcp_e2e", "outcome": "completed"}),
    )
    .await
    .unwrap();
    let estimate = fx.host_call("timeline.export_plan", json!({
        "projectId": project_id, "mode": "estimate", "size": "project", "fps": 30, "quality": "draft"
    })).await.unwrap();
    validate_estimate_response(&estimate).expect("host estimate matches Rust validator");
    let start_plan = fx.host_call("timeline.export_plan", json!({
        "projectId": project_id, "mode": "start", "size": "project", "fps": 30, "quality": "draft"
    })).await.unwrap();
    let mut export_req = parse_host_start_plan(
        start_plan,
        "exp_mcp_e2e".into(),
        project_id.clone(),
        Some("mcp-e2e-cut".into()),
        None,
        RevealMetaInput {
            thread_id: "thread-e2e".into(),
            local_epoch: 1,
            account_epoch: 1,
        },
    )
    .expect("host start plan matches Rust parser");
    export_req.default_downloads_dir = Some(p.downloads.clone());
    export_req.timestamp_override = Some("20261125-0100".into());
    let media_reg = Arc::new(MediaRegistry::new());
    let media_reg_hook = media_reg.clone();
    let pid_hook = project_id.clone();
    let guard = acquire_export_slot(&registry, "exp_mcp_e2e").unwrap();
    let snap = run_export_job(
        guard,
        export_req,
        ExportRunDeps {
            config: cfg,
            derive: None,
            probe: Arc::new(OsSystemProbe),
            resolve_source: Arc::new(|_, _| {
                Err(ServiceError::new("not_found", "no file media", false))
            }),
            on_complete: Arc::new(move |final_path| {
                let reg = media_reg_hook.clone();
                let pid = pid_hook.clone();
                Box::pin(async move { reg.register_export_handle(&pid, 1, 1, &final_path) })
            }),
            on_event: Arc::new(|_| {}),
        },
    )
    .await;

    assert_eq!(
        snap.state,
        JobState::Done,
        "real export failed: {:?}",
        snap.error
    );
    let output = snap.output.expect("export output");
    assert!(p.downloads.join(&output.file_name).is_file());
    assert!(!video_tmp_root(&p.app_data).join("exp_mcp_e2e").exists());
    let handle = media_reg
        .resolve_export_handle(project_id, &output.handle, 1)
        .unwrap();
    assert_eq!(&handle.read(1, 0, 16).unwrap()[4..8], b"ftyp");
}
