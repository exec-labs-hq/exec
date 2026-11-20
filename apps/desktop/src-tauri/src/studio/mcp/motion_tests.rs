//! Fail-before-fix conformance tests for SL12 (`canvas_motion_write`, door `motion_params`,
//! `exec-video-guide/motion.md`, 1-in-flight serialization, and `exec-studio://<project>/motion/<hash>.html`).
use std::time::{Duration, Instant};

use exec_domain::orchestration::skills::{skill_body, skill_files};
use exec_mcp_protocol::tool::Effect;
use ring::digest::{digest, SHA1_FOR_LEGACY_USE_ONLY};
use serde_json::{json, Map, Value};
use tauri::http::{header, Request, StatusCode};

use super::activity::{activity_label, descriptor_effect};
use super::host_call::envelope;
use super::host_timeline::{acquire_timeline_write_if_needed, require_writable_grant};
use super::identity::Authority;
use super::provider::strict_top_level;
use super::route::{kind, route, Kind, TOOLS};
use super::schemas::descriptors;
use crate::studio::{deadline::Deadline, test_project};

fn map(value: Value) -> Map<String, Value> {
    value.as_object().expect("json object").clone()
}

fn test_authority(run: Option<&str>) -> Authority {
    Authority {
        thread_id: "thread-1".into(),
        worktree: "/tmp/wt".into(),
        roots: vec!["/tmp/wt".into()],
        actor: run.map_or("agent:mcp:session-1".to_owned(), |r| format!("agent:{r}")),
        run_id: run.map(str::to_owned),
        account_epoch: 1,
        expires_at_ms: None,
    }
}

#[test]
fn canvas_motion_write_is_registered_within_24_kb_and_validates_xor_and_128_kib_bounds() {
    assert_eq!(TOOLS.len(), 31);
    assert!(TOOLS.contains(&"canvas_motion_write"));
    assert!(!TOOLS.contains(&"motion_params"));
    assert!(matches!(kind("canvas_motion_write"), Some(Kind::Host)));
    assert!(kind("motion_params").is_none());

    let catalog = descriptors();
    let mw = catalog
        .iter()
        .find(|d| d.name == "canvas_motion_write")
        .expect("canvas_motion_write descriptor");
    assert_eq!(mw.effect, Effect::Write);
    assert_eq!(mw.timeout_ms, Some(15_000));
    let html_max_len = mw.input_schema["properties"]["html"]["maxLength"].clone();
    assert_eq!(
        activity_label("canvas_motion_write"),
        Some("Writing motion graphic")
    );
    assert_eq!(
        descriptor_effect("canvas_motion_write"),
        Some(Effect::Write)
    );

    let video_tools: Vec<_> = catalog
        .into_iter()
        .filter(|d| {
            matches!(
                d.name.as_str(),
                "canvas_media_probe"
                    | "canvas_media_frame"
                    | "canvas_timeline_read"
                    | "canvas_timeline_edit"
                    | "canvas_generate_audio"
                    | "canvas_media_transcribe"
                    | "canvas_motion_write"
            )
        })
        .collect();
    assert_eq!(video_tools.len(), 7);
    assert!(serde_json::to_vec(&video_tools).unwrap().len() <= 24 * 1024);

    // Valid: html + place (including params.url primitive for end-card)
    let good_html_place = json!({
        "canvas": "cp_1",
        "run_id": "run-m1",
        "html": "<template><div id=\"root\">Hi</div><script>window.__timelines[\"$ID\"]=gsap.timeline({paused:true});</script></template>",
        "params": {"title": "Launch", "url": "exec.so", "stagger": 0.1, "accent": "#ff5a1f"},
        "params_def": [{"key": "title", "type": "text", "label": "Title", "default": "Launch"}],
        "place": {"start": 0, "dur": 90},
        "name": "Intro Title"
    });
    let checked = strict_top_level("canvas_motion_write", good_html_place).expect("top-level ok");
    let plan = route("canvas_motion_write", &checked).expect("route ok");
    assert!(plan.mutating);
    let (op, env) = envelope(&plan, "cp_1", &test_authority(Some("run-m1")));
    assert_eq!(op, "tool.call");
    assert_eq!(env["tool"], "canvas_motion_write");
    assert_eq!(env["runId"], "run-m1");

    // Valid: from_block + clip update
    let good_block_clip = json!({
        "canvas": "cp_1",
        "from_block": "title-kinetic",
        "params": {"text": "Ship"},
        "clip": "c_mot1"
    });
    assert!(route("canvas_motion_write", &map(good_block_clip)).is_ok());

    // 128..256 KiB UTF-8 passes wire/route ceiling so host can return structured exec_size; >256 KiB rejected at wire ceiling!
    assert_eq!(html_max_len, json!(262_144));
    let soft_oversize_html = "a".repeat(150_000);
    assert!(route(
        "canvas_motion_write",
        &map(
            json!({"canvas": "cp_1", "html": soft_oversize_html, "place": {"start": 0, "dur": 30}})
        )
    )
    .is_ok());
    let hard_dos_html = "a".repeat(262_145);
    assert!(route(
        "canvas_motion_write",
        &map(json!({"canvas": "cp_1", "html": hard_dos_html, "place": {"start": 0, "dur": 30}}))
    )
    .is_err());

    // XOR & forbidden path/url checks
    for bad in [
        // neither html nor from_block
        json!({"canvas": "cp_1", "place": {"start": 0, "dur": 60}}),
        // both html and from_block
        json!({"canvas": "cp_1", "html": "<template></template>", "from_block": "title-kinetic", "place": {"start": 0, "dur": 60}}),
        // neither clip nor place
        json!({"canvas": "cp_1", "html": "<template></template>"}),
        // both clip and place
        json!({"canvas": "cp_1", "html": "<template></template>", "clip": "c_1", "place": {"start": 0, "dur": 60}}),
        // invalid place dur / start
        json!({"canvas": "cp_1", "html": "<template></template>", "place": {"start": 0, "dur": 0}}),
        json!({"canvas": "cp_1", "html": "<template></template>", "place": {"start": -1, "dur": 60}}),
        // non-primitive params or forbidden path/url outside params
        json!({"canvas": "cp_1", "html": "<template></template>", "params": {"url": {"nested": 1}}, "place": {"start": 0, "dur": 60}}),
        json!({"canvas": "cp_1", "html": "<template></template>", "place": {"start": 0, "dur": 60, "path": "/etc/passwd"}}),
    ] {
        assert!(
            route("canvas_motion_write", &map(bad.clone())).is_err(),
            "expected bad motion_write input to fail: {bad}"
        );
    }

    // Door tool `motion_params` routes through `canvas_apply` (`expect: "write"`)
    let door_plan = route(
        "canvas_apply",
        &map(json!({"canvas": "cp_1", "name": "motion_params", "args": {"clip": "c_1", "values": {"title": "Next"}}})),
    )
    .expect("door route ok");
    assert!(door_plan.mutating);
    let (_, door_env) = envelope(&door_plan, "cp_1", &test_authority(Some("run-m1")));
    assert_eq!(door_env["tool"], "motion_params");
    assert_eq!(door_env["expect"], "write");
}

#[tokio::test]
async fn canvas_motion_write_shares_1_in_flight_per_canvas_lock_and_refuses_read_only_grant() {
    let dir_a = std::env::temp_dir().join(format!("exec-mw-a-{}", uuid::Uuid::new_v4()));
    let dir_b = std::env::temp_dir().join(format!("exec-mw-b-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir_a).unwrap();
    std::fs::create_dir_all(&dir_b).unwrap();
    let project_a = test_project::project(dir_a.clone(), 1);
    let project_b = test_project::project(dir_b.clone(), 1);
    let deadline = Deadline(Instant::now() + Duration::from_secs(5));

    let hold_motion = acquire_timeline_write_if_needed("canvas_motion_write", &project_a, deadline)
        .await
        .expect("acquires")
        .expect("permit held");

    // Concurrent canvas_timeline_edit OR canvas_motion_write on project_a waits / times out
    let short_deadline = Deadline(Instant::now() + Duration::from_millis(30));
    assert_eq!(
        acquire_timeline_write_if_needed("canvas_motion_write", &project_a, short_deadline)
            .await
            .unwrap_err()
            .code,
        "timeout"
    );
    assert_eq!(
        acquire_timeline_write_if_needed("canvas_timeline_edit", &project_a, short_deadline)
            .await
            .unwrap_err()
            .code,
        "timeout"
    );
    // Other canvas succeeds immediately
    assert!(
        acquire_timeline_write_if_needed("canvas_motion_write", &project_b, deadline)
            .await
            .unwrap()
            .is_some()
    );
    drop(hold_motion);

    let mut ro_grant = project_a.grant.clone();
    ro_grant.read_only = true;
    assert_eq!(
        require_writable_grant(true, &ro_grant, &project_a)
            .unwrap_err()
            .code,
        "not_allowed"
    );

    let _ = std::fs::remove_dir_all(&dir_a);
    let _ = std::fs::remove_dir_all(&dir_b);
}

#[test]
fn video_guide_publishes_motion_md_and_media_scheme_serves_bounded_sha1_motion_blobs() {
    let files = skill_files("exec-video-guide").expect("exec-video-guide registered");
    let motion_file = files
        .iter()
        .find(|f| f.path == "motion.md")
        .expect("motion.md must be published in exec-video-guide");
    assert!(motion_file.contents.contains("canvas_motion_write"));
    assert!(motion_file.contents.contains("motion_params"));
    assert!(motion_file.contents.contains("ExecKit"));
    assert!(skill_body("exec-video-guide")
        .unwrap()
        .contains("motion.md"));

    // Verify media_scheme serves exec-studio://<project>/motion/<hash>.html safely (<=128 KiB, SHA-1 verified)
    let dir = std::env::temp_dir().join(format!("studio-motion-serve-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir(&dir).unwrap();
    let canonical = dir.canonicalize().unwrap();
    let project = test_project::project(canonical.clone(), 1);

    let html_bytes = b"<template><div id=\"root\">Motion</div></template>";
    let sha1_hex: String = digest(&SHA1_FOR_LEGACY_USE_ONLY, html_bytes)
        .as_ref()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();

    let shard_dir = canonical.join("media").join(&sha1_hex[..2]);
    std::fs::create_dir_all(&shard_dir).unwrap();
    std::fs::write(shard_dir.join(format!("{sha1_hex}.html")), html_bytes).unwrap();

    let ok_resp = crate::studio::media_scheme::read_motion_blob_for_tests(&project, &sha1_hex)
        .expect("valid motion blob served");
    assert_eq!(ok_resp.status(), StatusCode::OK);
    assert_eq!(
        ok_resp.headers()[header::CONTENT_TYPE],
        "text/plain; charset=utf-8"
    );
    assert_eq!(ok_resp.headers()["X-Content-Type-Options"], "nosniff");
    assert_eq!(ok_resp.body().as_slice(), html_bytes);

    // Tampered bytes (SHA-1 mismatch) -> FORBIDDEN
    std::fs::write(shard_dir.join(format!("{sha1_hex}.html")), b"tampered").unwrap();
    assert_eq!(
        crate::studio::media_scheme::read_motion_blob_for_tests(&project, &sha1_hex).unwrap_err(),
        StatusCode::FORBIDDEN
    );

    // Oversize > 128 KiB -> FORBIDDEN
    let big = vec![b'x'; 131_073];
    let big_hex: String = digest(&SHA1_FOR_LEGACY_USE_ONLY, &big)
        .as_ref()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    let big_dir = canonical.join("media").join(&big_hex[..2]);
    std::fs::create_dir_all(&big_dir).unwrap();
    std::fs::write(big_dir.join(format!("{big_hex}.html")), &big).unwrap();
    assert_eq!(
        crate::studio::media_scheme::read_motion_blob_for_tests(&project, &big_hex).unwrap_err(),
        StatusCode::FORBIDDEN
    );

    // Non-studio webview refused
    let req = Request::builder()
        .uri(format!("exec-studio://cp_a/motion/{sha1_hex}.html"))
        .method("GET")
        .body(Vec::new())
        .unwrap();
    assert!(crate::studio::media_scheme::parse_motion_uri_for_tests("auth", &req).is_err());
    assert!(crate::studio::media_scheme::parse_motion_uri_for_tests("console", &req).is_ok());

    let _ = std::fs::remove_dir_all(&canonical);
}
