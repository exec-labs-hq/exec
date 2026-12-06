//! End-to-end mixed 2D + 3D (`Scene3D` / `.motion3d`) + GLB + musical audio regression proof.
#[path = "video_motion3d_e2e_support.rs"]
mod support;

use std::{fs, sync::Arc};

use serde_json::{json, Value};

use super::{
    provider::strict_top_level,
    video_host_e2e_tests::fixture::{job_scope, LiveHostFixture, NoopAwake},
    video_launch_proof_rig::{near, rgb, scene_html, Rig},
};
use crate::studio::{
    duplicate_stage::DuplicateStage,
    video::{
        commands::probe::probe_file,
        helper::{resolve_helper_binary, HelperConfig},
        helper_call::{run_capture_jobs, CaptureJobItem},
        job::{cancel::CancelToken, registry::JobRegistry, run_types::SourcePathResolver},
    },
};
use support::{
    assert_motion_check_clean, capture_spec, decode_pixels, derive_peaks, hero_scene3d,
    install_verified_component, mcp_call, musical_wav_bytes, resolve_blob, store_blob,
};

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn mixed_2d_and_3d_film_with_glb_and_music_renders_exports_and_reopens_offline() {
    let fx = LiveHostFixture::spawn().await;
    let p = fx.open_ready_project("run_proof").await;
    let pid = &p.project_id;
    let cfg = HelperConfig::new(resolve_helper_binary().unwrap(), p.app_data.clone());
    let jobs = JobRegistry::new(Arc::new(NoopAwake));
    let glb_bytes = install_verified_component(&p.app_data);
    let glb_hash = store_blob(&p.project_dir, &glb_bytes, "glb");
    let wav = musical_wav_bytes(5);
    let wav_hash = store_blob(&p.project_dir, &wav, "wav");
    fx.host_call(
        "media.register",
        json!({
            "projectId": pid, "hash": wav_hash, "ext": "wav", "kind": "audio", "mime": "audio/wav",
            "bytes": wav.len(), "source": "imported", "durationMs": 5000, "hasAudio": true,
        }),
    )
    .await
    .unwrap();
    let wav_path = resolve_blob(&p.project_dir, &wav_hash, "wav").unwrap();
    let src_peaks = p
        .project_dir
        .join(format!("media/derived/{wav_hash}/peaks-v1.bin"));
    let derived_src_peaks = derive_peaks(&cfg, &wav_path, &src_peaks, "peaks-src").await;
    assert!(derived_src_peaks.iter().max() >= Some(&20));

    let set = mcp_call(&fx, &p, "video_timeline_edit", json!({"canvas": pid, "ops": [
        {"op": "settings", "width": 640, "height": 360, "fps": 30, "require_empty": true},
        {"op": "track_add", "id": "film", "kind": "motion", "name": "Scenes"},
        {"op": "track_add", "id": "music", "kind": "music", "name": "Music"},
        {"op": "place", "track": "music", "start": 0, "clip": {"id": "bed", "type": "media", "mediaKind": "audio", "name": "Soundtrack", "dur": 120, "src": {"hash": wav_hash, "ext": "wav"}}}
    ]})).await;
    assert_eq!(set.value["applied"], 4);

    mcp_call(&fx, &p, "video_motion_write", json!({"canvas": pid, "name": "Intro Card", "html": scene_html("#144054", "Introduce"), "place": {"id": "intro_2d", "track": "film", "start": 0, "dur": 30}})).await;
    let hero = mcp_call(&fx, &p, "video_motion_write", json!({"canvas": pid, "name": "Hero Orbit", "scene3d": hero_scene3d("bed"), "assets": {"device": glb_hash}, "place": {"id": "hero_3d", "track": "film", "start": 30, "dur": 60}})).await;
    assert!(
        hero.value["findings"].as_array().unwrap().is_empty(),
        "{:?}",
        hero.value
    );
    let hero_ver = hero.value["version"].as_str().unwrap().to_owned();
    mcp_call(&fx, &p, "video_motion_write", json!({"canvas": pid, "name": "Payoff Card", "html": scene_html("#a6384e", "Payoff"), "place": {"id": "payoff_2d", "track": "film", "start": 90, "dur": 30}})).await;

    let read_3d = mcp_call(
        &fx,
        &p,
        "video_timeline_read",
        json!({"canvas": pid, "clip": "hero_3d", "source": true}),
    )
    .await;
    let motion = &read_3d.value["motion"];
    assert_eq!(motion["kind"], json!("motion3d"));
    assert_eq!(motion["renderer_abi"], json!("motion3d-v1"));
    assert_eq!(motion["version"], json!(hero_ver));
    assert_eq!(motion["assets"]["device"]["hash"], json!(glb_hash));
    assert_eq!(motion["cues"].as_array().unwrap().len(), 2);
    assert_eq!(motion["audio_binding"]["clipId"], json!("bed"));

    assert_motion_check_clean(&fx, &p, &cfg, &jobs, "hero_3d").await;

    let look = fx
        .host_call("timeline.compile_look", json!({"projectId": pid}))
        .await
        .unwrap();
    let seek_cap = run_capture_jobs(
        &cfg,
        &jobs,
        None,
        "seek-3d",
        job_scope(pid, "run_proof"),
        capture_spec(&p.project_dir, &look),
        vec![CaptureJobItem::Frames {
            times: vec![1.5, 2.5, 1.5],
            out_dir_rel: "frames".into(),
            max_width: Some(640),
        }],
    )
    .await
    .unwrap();
    let (w0, h0, px0) = decode_pixels(&seek_cap.frames[0]);
    let (_, _, px1) = decode_pixels(&seek_cap.frames[1]);
    let (_, _, px2) = decode_pixels(&seek_cap.frames[2]);
    assert_eq!((w0, h0), (640, 360));
    assert_eq!(px0, px2, "t=1.5s A -> B -> A must match pixel-for-pixel");
    let differing = px0.iter().zip(&px1).filter(|(a, b)| a != b).count();
    if differing <= 500 {
        // Evidence for a hosted-runner failure: is the scene blank, or only static?
        let off_background = |px: &[[u8; 3]]| px.iter().filter(|p| **p != px[0]).count();
        if let Some(root) = std::env::var_os("EXEC_CI_KEEP_ARTIFACTS") {
            let dir = std::path::Path::new(&root).join("seek3d");
            let _ = fs::create_dir_all(&dir);
            for (i, f) in seek_cap.frames.iter().enumerate() {
                let _ = fs::copy(f, dir.join(format!("frame{i}.png")));
            }
        }
        panic!(
            "t=1.5s and t=2.5s must differ: {differing} pixels differ; off-background pixels {} and {}; corner {:?}",
            off_background(&px0),
            off_background(&px1),
            px0[0]
        );
    }

    strict_top_level("video_project_package", json!({"canvas": pid})).unwrap();
    let pkg_stage = DuplicateStage::create_for_package(p.downloads.clone()).unwrap();
    let saved = fx.host_call("project.packageVideo", json!({"projectId": pid, "clientId": "e2e-client", "callerActor": "agent:run_proof", "stageDirectory": pkg_stage.directory(), "stageLease": {"token": pkg_stage.token}})).await.unwrap();
    let exported = pkg_stage.publish_package("mixed3d.exec-motion").unwrap();
    let marker: Value =
        serde_json::from_slice(&fs::read(exported.join("motion-project.json")).unwrap()).unwrap();
    assert_eq!(marker["version"], json!(2));
    assert_eq!(marker["rendererAbi"], json!("motion3d-v1"));
    let canvas_json: Value =
        serde_json::from_slice(&fs::read(exported.join("canvas.json")).unwrap()).unwrap();
    assert_eq!(canvas_json["schema"], 3);

    let inspected = fx
        .host_call(
            "editor.inspectMotionImport",
            json!({"sourceDirectory": exported}),
        )
        .await
        .unwrap();
    assert_eq!(inspected["kind"], json!("plan"));
    assert_eq!(inspected["plan"]["placements"].as_array().unwrap().len(), 3);
    let reopen_dir = fx.root.join("reopen");
    fs::create_dir(&reopen_dir).unwrap();
    let prepared = fx.host_call("editor.prepareMotionImport", json!({"sourceDirectory": exported, "stageDirectory": reopen_dir, "expectedSnapshotHash": saved["snapshotHash"]})).await.unwrap();
    let reopened = prepared["projectId"].as_str().unwrap().to_owned();
    fx.host_call("project.open", json!({"projectDir": reopen_dir.join("project"), "wiringDir": fx.root.join("reopen-wiring"), "blobDir": fx.root.join("reopen-blobs"), "clientId": "reopened-client", "actor": "person:e2e"})).await.unwrap();
    fx.host_call(
        "run.end",
        json!({"projectId": pid, "runId": "run_proof", "outcome": "completed"}),
    )
    .await
    .unwrap();

    let rig = Rig {
        fx: &fx,
        cfg,
        jobs,
        project_id: reopened,
        seq: 0.into(),
    };
    let resolver: SourcePathResolver = {
        let dir = reopen_dir.join("project");
        Arc::new(move |h, e| resolve_blob(&dir, h, e))
    };
    let mp4 = rig.export_with_sources(&p.downloads, resolver).await;
    let mp4_parent = mp4.parent().unwrap().canonicalize().unwrap();
    let facts = probe_file(
        &p.app_data,
        &mp4_parent,
        &mp4_parent.join(mp4.file_name().unwrap()),
        fs::metadata(&mp4).unwrap().len(),
        CancelToken::new(),
    )
    .await
    .unwrap();
    assert!(
        facts.has_audio && facts.duration_ms.abs_diff(4_000) <= 50,
        "{facts:?}"
    );
    let intro_px = rig.export_frame(&mp4, 500, "intro").await;
    let payoff_px = rig.export_frame(&mp4, 3500, "payoff").await;
    assert!(near(intro_px, rgb("#144054")));
    assert!(near(payoff_px, rgb("#a6384e")));
    let mp4_peaks = derive_peaks(
        &rig.cfg,
        &mp4,
        &p.downloads.join("mp4-peaks/peaks-v1.bin"),
        "peaks-mp4",
    )
    .await;
    assert!(mp4_peaks.len().abs_diff(200) <= 4 && mp4_peaks.iter().copied().max() >= Some(20));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn mcp_3d_presets_patch_and_import_paths_round_trip() {
    assert!(super::video_media_import::parse_worktree_relative_path("assets/hero.glb").is_ok());
    assert!(super::video_media_import::parse_worktree_relative_path("../escape.glb").is_err());
    assert!(super::video_media_import::parse_worktree_relative_path("/abs/escape.glb").is_err());
    let import_open =
        json!({"create": {"title": "Imported Cut", "import_motion": "exports/cut.exec-motion"}});
    assert!(
        super::open_args::parse_open(import_open.as_object().unwrap(), Some("/worktree")).is_ok()
    );
    strict_top_level(
        "video_media_import",
        json!({"canvas": "prj_1", "file": "assets/hero.glb"}),
    )
    .unwrap();

    let fx = LiveHostFixture::spawn().await;
    let p = fx.open_ready_project("run_mcp_3d").await;
    let pid = p.project_id.as_str();
    install_verified_component(&p.app_data);
    mcp_call(&fx, &p, "video_timeline_edit", json!({
        "canvas": pid, "ops": [{"op": "track_add", "id": "film", "kind": "motion", "name": "Scenes"}]
    })).await;
    let blocks = mcp_call(
        &fx,
        &p,
        "video_motion_blocks",
        json!({"canvas": pid, "family": "3d"}),
    )
    .await;
    let ids: Vec<&str> = blocks.value["blocks"]
        .as_array()
        .unwrap()
        .iter()
        .map(|b| b["id"].as_str().unwrap())
        .collect();
    assert_eq!(ids, vec!["product-orbit", "cards-in-depth", "audio-pulse"]);

    let (name, scene, glb_hash) = crate::studio::commands::load_and_stage_preset_from_app_data(
        &p.app_data,
        &p.project_dir,
        "product-orbit",
    )
    .await
    .unwrap();
    let wrote = mcp_call(&fx, &p, "video_motion_write", json!({
        "canvas": pid, "name": name, "scene3d": scene, "assets": {"device": glb_hash.unwrap()}, "place": {"track": "film", "start": 0, "dur": 90}
    })).await;
    let cid = wrote.value["clip"]["id"].as_str().unwrap().to_owned();
    let v1 = wrote.value["version"].as_str().unwrap().to_owned();

    let patched = mcp_call(&fx, &p, "video_motion_write", json!({
        "canvas": pid, "clip": cid, "expected_version": v1,
        "patch_3d": [
            {"op": "set_camera", "patch": {"fovDeg": 31.0}},
            {"op": "set_environment", "patch": {"exposure": 1.25}},
            {"op": "upsert_keyframe", "channelId": "ch-fov-mcp", "targetKind": "camera", "targetId": "camera", "property": "fovDeg",
             "at": 5000, "ease": "ease-in-out", "value": 28.0}
        ]
    })).await;
    assert_ne!(patched.value["version"].as_str().unwrap(), v1);
    assert_eq!(patched.value["clip"]["id"].as_str(), Some(cid.as_str()));
    let read = mcp_call(
        &fx,
        &p,
        "video_timeline_read",
        json!({"canvas": pid, "clip": cid, "source": true}),
    )
    .await;
    let scene3d = &read.value["motion"]["scene3d"];
    assert_eq!(scene3d["camera"]["fovDeg"], json!(31));
    assert_eq!(scene3d["environment"]["exposure"], json!(1.25));
}
