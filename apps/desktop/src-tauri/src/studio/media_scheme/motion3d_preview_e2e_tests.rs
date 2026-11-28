//! End-to-end Rust preview scheme integration test for `motion3d-v1`.
//! Proves every URL loaded by the live Desktop Editor preview (`motion3d-host-bridge.js`,
//! `motion3d-realm.html`, relative `./motion3d-runtime.iife.js`, `.motion3d`, `.glb`, and
//! `peaks-v1.bin`) passes Wry's `http::Request::builder().uri(...)` gate and serves 200 OK
//! with CORS headers through `media_scheme`.

use std::fs;
use std::path::Path;
use std::sync::Arc;

use ring::digest::{digest, SHA1_FOR_LEGACY_USE_ONLY};
use tauri::http::{header, Request, StatusCode};

use super::*;
use crate::studio::{media_registry::MediaRegistry, test_project, video::motion3d_component};
const PROJECT_ID: &str = "cp_2976600f-792a-4245-89ce-05b36a694839";

fn sha1_hex(bytes: &[u8]) -> String {
    digest(&SHA1_FOR_LEGACY_USE_ONLY, bytes)
        .as_ref()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

fn write_project_blob(project_dir: &Path, ext: &str, bytes: &[u8]) -> String {
    let hash = sha1_hex(bytes);
    let shard = project_dir.join("media").join(&hash[..2]);
    fs::create_dir_all(&shard).unwrap();
    fs::write(shard.join(format!("{hash}.{ext}")), bytes).unwrap();
    hash
}

#[tokio::test]
async fn live_editor_preview_urls_pass_wry_uri_gate_and_serve_verified_3d_assets_end_to_end() {
    let component_src = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../.cache/motion3d-component/motion3d-v1");
    assert!(
        component_src.join("manifest.json").is_file(),
        "dev motion3d-v1 component must be built in .cache/motion3d-component/motion3d-v1"
    );

    // 1. Regression guard: when `<script src="exec-studio://.../motion3d-host-bridge.js">` executes
    // in `<head>` of `PlayerSurface`'s `srcdoc` before `<body>` (`#exec-motion3d-spec`) is parsed,
    // `document.currentScript` becomes `null` by `DOMContentLoaded`. Falling back to relative
    // `vendor/motion3d-realm.html` resolves against the Vite/Tauri origin (`403`/`404`) instead of
    // `exec-studio://<projectId>/runtime/motion3d-v1/motion3d-realm.html`.
    let broken_srcdoc_fallback = Request::builder()
        .uri("http://localhost:5174/vendor/motion3d-realm.html")
        .method("GET")
        .body(Vec::<u8>::new())
        .unwrap();
    assert_eq!(
        request_target("console", &broken_srcdoc_fallback),
        Err(StatusCode::FORBIDDEN)
    );
    let bridge_js = fs::read_to_string(component_src.join("motion3d-host-bridge.js")).unwrap();
    assert!(
        bridge_js.contains("script[src*=\"motion3d-host-bridge\"]")
            && !bridge_js.contains("motion3d-realm.html#"),
        "motion3d-host-bridge.js must preserve script src across DOMContentLoaded and keep realmUrl fragment-free"
    );

    // 2. Stage a real Editor project with `.motion3d`, `product-orbit.glb`, and `peaks-v1.bin`.
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().canonicalize().unwrap();
    let app_data = root.join("app-data");
    let project_dir = root.join("editor").join("spatial-launch-teaser-3d");
    fs::create_dir_all(&app_data).unwrap();
    fs::create_dir_all(&project_dir).unwrap();

    let (_, glb_bytes) =
        motion3d_component::read_verified_from_dir(&component_src, "product-orbit.glb").unwrap();
    let (_, presets_bytes) =
        motion3d_component::read_verified_from_dir(&component_src, "presets.json").unwrap();
    let presets: serde_json::Value = serde_json::from_slice(&presets_bytes).unwrap();
    let scene_bytes = serde_json::to_vec(&presets["presets"][0]["scene"]).unwrap();

    let scene_hash = write_project_blob(&project_dir, "motion3d", &scene_bytes);
    let glb_hash = write_project_blob(&project_dir, "glb", &glb_bytes);
    let audio_hash = "8ada58e6ed252022bcb38832f17f2fd088e0a966";
    let derived_dir = project_dir.join("media").join("derived").join(audio_hash);
    fs::create_dir_all(&derived_dir).unwrap();
    let peaks_bytes: Vec<u8> = (0..200_u8).collect();
    fs::write(derived_dir.join("peaks-v1.bin"), &peaks_bytes).unwrap();

    // Stage the component into `app_data` via the real verifier.
    let staged_dir = app_data.join("components").join("motion3d-source");
    fs::create_dir_all(&staged_dir).unwrap();
    for entry in fs::read_dir(&component_src).unwrap() {
        let entry = entry.unwrap();
        if entry.file_type().unwrap().is_file() {
            fs::copy(entry.path(), staged_dir.join(entry.file_name())).unwrap();
        }
    }
    let (_, bridge_served) =
        motion3d_component::ensure_and_read_runtime_file(&app_data, "motion3d-host-bridge.js")
            .await
            .unwrap();
    assert!(!bridge_served.is_empty());

    let mut project = test_project::project(project_dir, 1);
    Arc::get_mut(&mut project).unwrap().id = PROJECT_ID.to_owned();
    let registry = MediaRegistry::new();
    // 3. Drive every exact preview URL through Wry's `Request::builder().uri(...)`,
    // `request_target("console", ...)`, `serve_runtime_response` / `serve_target_blocking`, and CORS.
    let preview_urls = [
        (
            format!("exec-studio://{PROJECT_ID}/runtime/motion3d-v1/motion3d-host-bridge.js"),
            "text/javascript",
        ),
        (
            format!("exec-studio://{PROJECT_ID}/runtime/motion3d-v1/motion3d-realm.html"),
            "text/html",
        ),
        (
            format!("exec-studio://{PROJECT_ID}/runtime/motion3d-v1/motion3d-runtime.iife.js"),
            "text/javascript",
        ),
        (
            format!("exec-studio://{PROJECT_ID}/motion/{scene_hash}.motion3d"),
            "application/json; charset=utf-8",
        ),
        (
            format!("exec-studio://{PROJECT_ID}/model/{glb_hash}.glb"),
            "model/gltf-binary",
        ),
        (
            format!("exec-studio://{PROJECT_ID}/derived/{audio_hash}/peaks-v1.bin"),
            "application/octet-stream",
        ),
    ];

    for (uri, expected_mime) in preview_urls {
        let req = Request::builder()
            .uri(&uri)
            .method("GET")
            .body(Vec::new())
            .unwrap_or_else(|e| panic!("Wry URI gate rejected preview URL {uri}: {e}"));
        let target = request_target("console", &req)
            .unwrap_or_else(|s| panic!("request_target rejected {uri} with {s}"));
        let raw_resp = match target {
            SchemeTarget::RuntimeMotion3d { file, .. } => {
                motion3d::serve_runtime_response(&app_data, &file)
                    .await
                    .unwrap_or_else(|s| panic!("serve_runtime_response failed for {uri}: {s}"))
            }
            other => motion::serve_target_blocking(&registry, &project, other, None)
                .unwrap_or_else(|s| panic!("serve_target_blocking failed for {uri}: {s}")),
        };
        let resp = cors::with_cors(raw_resp);
        assert_eq!(resp.status(), StatusCode::OK, "non-200 for {uri}");
        assert_eq!(resp.headers()[header::CONTENT_TYPE], expected_mime);
        assert_eq!(resp.headers()[header::ACCESS_CONTROL_ALLOW_ORIGIN], "*");
        assert!(!resp.body().is_empty(), "empty body for {uri}");
    }
}
