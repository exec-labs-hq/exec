//! Shared fixture, blob staging, peaks, pixel, and check helpers for `video_motion3d_e2e_tests`.

use std::{
    fs,
    path::{Path, PathBuf},
    sync::Arc,
};

use base64::Engine;
use exec_domain::reliability::ServiceError;
use exec_mcp_protocol::tool::ToolOutput;
use ring::digest::{digest, SHA1_FOR_LEGACY_USE_ONLY};
use serde_json::{json, Value};

use super::super::{
    provider::strict_top_level,
    video_host_e2e_tests::fixture::{job_scope, LiveHostFixture, ReadyProject},
    video_motion_check::{
        build_motion_check_output, build_sample_schedule, parse_motion_check_args,
    },
};
use crate::studio::video::{
    helper::{run_helper, HelperConfig, HelperMode},
    helper_call::{run_motion_check_job, CapturePageSpec, StagedAsset},
    job::{cancel::CancelToken, registry::JobRegistry},
    motion3d_component,
};

pub(super) async fn mcp_call(
    fx: &LiveHostFixture,
    p: &ReadyProject,
    tool: &str,
    args: Value,
) -> ToolOutput {
    fx.mcp_host_roundtrip(tool, args, &p.project_id, &p.authority)
        .await
}

pub(super) fn store_blob(project_dir: &Path, bytes: &[u8], ext: &str) -> String {
    let hash: String = digest(&SHA1_FOR_LEGACY_USE_ONLY, bytes)
        .as_ref()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    let shard = project_dir.join("media").join(&hash[..2]);
    fs::create_dir_all(&shard).unwrap();
    fs::write(shard.join(format!("{hash}.{ext}")), bytes).unwrap();
    hash
}

pub(super) fn install_verified_component(app_data: &Path) -> Vec<u8> {
    let cache = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../.cache/motion3d-component/motion3d-v1");
    let (glb_mime, glb) =
        motion3d_component::read_verified_from_dir(&cache, "product-orbit.glb").unwrap();
    assert_eq!(glb_mime, "model/gltf-binary");
    for f in [
        "presets.json",
        "motion3d-runtime.iife.js",
        "motion3d-host-bridge.js",
        "motion3d-realm.html",
    ] {
        let (_, body) = motion3d_component::read_verified_from_dir(&cache, f).unwrap();
        assert!(!body.is_empty());
    }
    let (mime, js) =
        motion3d_component::read_verified_runtime_file(app_data, "motion3d-runtime.iife.js")
            .unwrap();
    assert!(mime == "text/javascript" && !js.is_empty());
    glb
}

pub(super) fn musical_wav_bytes(secs: u32) -> Vec<u8> {
    let (rate, n) = (8000u32, 8000 * secs);
    let mut out = Vec::with_capacity(44 + n as usize * 2);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(36 + n * 2).to_le_bytes());
    out.extend_from_slice(b"WAVEfmt \x10\x00\x00\x00\x01\x00\x01\x00");
    out.extend_from_slice(&rate.to_le_bytes());
    out.extend_from_slice(&(rate * 2).to_le_bytes());
    out.extend_from_slice(b"\x02\x00\x10\x00data");
    out.extend_from_slice(&(n * 2).to_le_bytes());
    for i in 0..n {
        let (t, tau) = (i as f64 / rate as f64, std::f64::consts::TAU);
        let s = ((t * 440.0 * tau).sin() * 5200.0 + (t * 659.25 * tau).sin() * 3800.0) as i16;
        out.extend_from_slice(&s.to_le_bytes());
    }
    out
}

pub(super) fn resolve_blob(dir: &Path, hash: &str, ext: &str) -> Result<PathBuf, ServiceError> {
    let is_peaks = ext.eq_ignore_ascii_case("peaks-v1.bin") || ext.eq_ignore_ascii_case("peaks-v1");
    let p = if is_peaks {
        dir.join(format!("media/derived/{hash}/peaks-v1.bin"))
    } else {
        dir.join(format!("media/{}/{hash}.{ext}", &hash[..2]))
    };
    p.is_file()
        .then_some(p)
        .ok_or_else(|| ServiceError::new("not_found", "missing media", false))
}

pub(super) fn capture_spec(dir: &Path, reply: &Value) -> CapturePageSpec {
    let mut assets = Vec::new();
    let mut push = |key: String, path: PathBuf| assets.push(StagedAsset { key, path });
    for src in reply["assets"].as_array().unwrap() {
        let (h, e) = (src["hash"].as_str().unwrap(), src["ext"].as_str().unwrap());
        let path = resolve_blob(dir, h, e).unwrap();
        push(format!("assets/{h}.{e}"), path.clone());
        push(h.to_owned(), path);
    }
    if let Some(map) = reply.get("assetKeys").and_then(Value::as_object) {
        for (key, src) in map {
            let (h, e) = (src["hash"].as_str().unwrap(), src["ext"].as_str().unwrap());
            push(key.clone(), resolve_blob(dir, h, e).unwrap());
        }
    }
    CapturePageSpec {
        html: reply["html"].as_str().unwrap().to_owned(),
        width: reply["width"].as_u64().unwrap() as u32,
        height: reply["height"].as_u64().unwrap() as u32,
        fps: reply["fps"].as_u64().unwrap() as u32,
        assets,
        vendor_dir_override: None,
        needs_motion3d: reply["needsMotion3d"].as_bool().unwrap_or(false),
    }
}

pub(super) fn decode_pixels(png: &Path) -> (usize, usize, Vec<[u8; 3]>) {
    let bmp = png.with_extension("bmp");
    let st = std::process::Command::new("/usr/bin/sips")
        .args(["-s", "format", "bmp"])
        .arg(png)
        .arg("--out")
        .arg(&bmp)
        .output()
        .unwrap();
    assert!(st.status.success());
    let b = fs::read(&bmp).unwrap();
    let off = u32::from_le_bytes(b[10..14].try_into().unwrap()) as usize;
    let w = i32::from_le_bytes(b[18..22].try_into().unwrap()) as usize;
    let h = i32::from_le_bytes(b[22..26].try_into().unwrap()).unsigned_abs() as usize;
    let bpp = u16::from_le_bytes(b[28..30].try_into().unwrap()) as usize / 8;
    let stride = (w * bpp).div_ceil(4) * 4;
    let mut px = Vec::with_capacity(w * h);
    for y in 0..h {
        for x in 0..w {
            let p = off + y * stride + x * bpp;
            px.push([b[p + 2], b[p + 1], b[p]]);
        }
    }
    (w, h, px)
}

pub(super) async fn derive_peaks(cfg: &HelperConfig, inp: &Path, out: &Path, tag: &str) -> Vec<u8> {
    let out_dir = out.parent().unwrap();
    fs::create_dir_all(out_dir).unwrap();
    let in_r = inp.parent().unwrap().canonicalize().unwrap();
    let out_r = out_dir.canonicalize().unwrap();
    let in_f = in_r.join(inp.file_name().unwrap());
    let out_f = out_r.join(out.file_name().unwrap());
    let req = json!({
        "v": 1, "roots": [in_r.to_string_lossy()], "outDir": out_r.to_string_lossy(),
        "recipe": "peaks-v1", "path": in_f.to_string_lossy(), "out": out_f.to_string_lossy(),
    });
    run_helper(
        cfg,
        tag,
        HelperMode::Derive,
        req,
        CancelToken::new(),
        |_| {},
    )
    .await
    .expect("peaks derive");
    fs::read(out_f).unwrap()
}

pub(super) async fn assert_motion_check_clean(
    fx: &LiveHostFixture,
    p: &ReadyProject,
    cfg: &HelperConfig,
    jobs: &Arc<JobRegistry>,
    clip_id: &str,
) {
    let raw = strict_top_level(
        "video_motion_check",
        json!({"canvas": &p.project_id, "clip": clip_id}),
    )
    .unwrap();
    let chk_args = parse_motion_check_args(&raw).unwrap();
    let cap_reply = fx
        .host_call(
            "timeline.compile_capture",
            json!({"projectId": &p.project_id, "clipId": chk_args.clip}),
        )
        .await
        .unwrap();
    let sched = build_sample_schedule(60, 30, chk_args.at.as_deref());
    let chk_out = run_motion_check_job(
        cfg,
        jobs,
        None,
        "mcheck-3d",
        job_scope(&p.project_id, "run_proof"),
        capture_spec(&p.project_dir, &cap_reply),
        &sched.progress,
        &sched.times_s,
        &sched.labels,
    )
    .await
    .unwrap();
    let static_findings = cap_reply["staticFindings"].as_array().unwrap().clone();
    let chk_tool = build_motion_check_output(
        clip_id,
        60,
        &sched,
        static_findings,
        chk_out.findings,
        chk_out.sheet,
    )
    .unwrap();
    let findings = chk_tool.value["findings"].as_array().unwrap();
    assert!(
        findings.iter().all(|f| f["level"] != "error"),
        "{findings:?}"
    );
    let chk_jpg = base64::engine::general_purpose::STANDARD
        .decode(&chk_tool.image.unwrap().data)
        .unwrap();
    assert!(chk_jpg.len() > 256 && chk_jpg[..3] == [0xFF, 0xD8, 0xFF]);
}

pub(super) fn hero_scene3d(music_clip_id: &str) -> Value {
    json!({
        "version": 1, "rendererAbi": "motion3d-v1", "durationMs": 2000, "seed": 104729,
        "environment": {"background": "#0d1017", "exposure": 1.15, "toneMapping": "aces"},
        "camera": {"kind": "perspective", "fovDeg": 38, "near": 0.1, "far": 100, "position": [2.25, 0.72, 2.85], "target": [0.0, -0.04, 0.0], "up": [0.0, 1.0, 0.0], "rollDeg": 0},
        "lights": [
            {"id": "light-ambient", "name": "Fill", "kind": "ambient", "color": "#cfd8ec", "intensity": 0.65},
            {"id": "light-key", "name": "Key", "kind": "directional", "color": "#fff1e0", "intensity": 2.4, "position": [3.2, 3.8, 4.0], "target": [0.0, 0.05, 0.0]},
            {"id": "light-rim", "name": "Rim", "kind": "spot", "color": "#5ea8ff", "intensity": 3.1, "position": [-3.4, 2.3, -2.7], "target": [0.0, 0.08, 0.0], "angleDeg": 44, "penumbra": 0.65, "distance": 18}
        ],
        "materials": [
            {"id": "mat-floor", "name": "Stage", "preset": "matte", "color": "#141924", "opacity": 1.0, "roughness": 0.85, "metalness": 0.08},
            {"id": "mat-halo", "name": "Halo", "preset": "glossy", "color": "#2563eb", "opacity": 0.95, "roughness": 0.18, "metalness": 0.35, "emissive": "#3b82f6", "emissiveIntensity": 0.85}
        ],
        "nodes": [
            {"id": "studio-floor", "name": "Floor", "parentId": null, "visible": true, "kind": "primitive", "shape": "cylinder", "size": [5.4, 0.08, 5.4], "position": [0.0, -0.7, 0.0], "rotation": [0.0, 0.0, 0.0], "scale": [1.0, 1.0, 1.0], "materialId": "mat-floor"},
            {"id": "accent-halo", "name": "Halo", "parentId": null, "visible": true, "kind": "primitive", "shape": "torus", "size": [2.2, 0.16, 2.2], "position": [0.0, -0.58, -0.05], "rotation": [90.0, 0.0, 0.0], "scale": [1.0, 1.0, 1.0], "materialId": "mat-halo"},
            {"id": "hero-device", "name": "Device", "parentId": null, "visible": true, "kind": "glb", "modelAssetKey": "device", "clipIndex": null, "clipMode": "clamp", "clipSpeed": 1.0, "position": [0.0, 0.0, 0.0], "rotation": [0.0, -32.0, 0.0], "scale": [1.0, 1.0, 1.0]}
        ],
        "channels": [
            {"id": "ch-cam-pos", "targetKind": "camera", "targetId": "camera", "property": "position", "keyframes": [
                {"at": 0, "ease": "linear", "value": [2.35, 0.78, 2.65]}, {"at": 5000, "ease": "ease-in-out", "value": [-0.15, 0.45, 3.15]}, {"at": 10000, "ease": "ease-out", "value": [-2.35, 0.24, 2.65]}
            ]},
            {"id": "ch-cam-target", "targetKind": "camera", "targetId": "camera", "property": "target", "keyframes": [
                {"at": 0, "ease": "linear", "value": [0.0, -0.06, 0.0]}, {"at": 10000, "ease": "ease-out", "value": [0.28, 0.04, 0.0]}
            ]},
            {"id": "ch-device-rot", "targetKind": "node", "targetId": "hero-device", "property": "rotation", "keyframes": [
                {"at": 0, "ease": "linear", "value": [0.0, -36.0, 0.0]}, {"at": 10000, "ease": "ease-in-out", "value": [12.0, 48.0, 0.0]}
            ]},
            {"id": "ch-halo-color", "targetKind": "material", "targetId": "mat-halo", "property": "color", "keyframes": [
                {"at": 0, "ease": "linear", "value": "#2563eb"}, {"at": 10000, "ease": "linear", "value": "#f97316"}
            ]}
        ],
        "cues": [{"id": "cue-orbit-entry", "name": "Orbit entry", "atTick": 2500}, {"id": "cue-payoff-handoff", "name": "Payoff handoff", "atTick": 7500}],
        "audioBinding": {"clipId": music_clip_id, "mode": "amplitude", "required": false, "analyzerVersion": "peaks-v1", "smoothingFrames": 2, "gain": 1.25, "targetKind": "node", "targetId": "accent-halo", "property": "scaleUniform", "min": 0.9, "max": 1.3}
    })
}
