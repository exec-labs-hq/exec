#![allow(clippy::unwrap_used, clippy::expect_used)]
//! Fail-before-fix Rust tests for SL10 native audio generation, streaming caps, deadlines, and catalog rules.

use std::sync::atomic::Ordering;
use std::time::Duration;

use serde_json::{json, Map};

use super::audio_test_support::{
    future_deadline, ok_fences, stream_server, DiskAudioHarness, StreamReply,
};
use super::catalog::{self, PersonChips, Saved};
use super::job::JobKind;
use super::memory::reservation_units_for_kind;
use super::runner_audio::{drive_audio, AudioPlan, AudioSettlement};
use crate::studio::manifest::sha1_hex;

fn music_plan(
    prompt: &str,
    params: Map<String, serde_json::Value>,
    req_len: Option<u64>,
) -> AudioPlan {
    AudioPlan {
        kind: "music".into(),
        prompt: Some(prompt.into()),
        text: None,
        model: "openrouter:google/lyria-3-pro-preview".into(),
        params,
        requested_length_s: req_len,
        refs: Vec::new(),
    }
}

#[test]
fn job_kind_deadlines_are_150s_for_image_and_240s_for_audio() {
    assert_eq!(JobKind::Image.deadline(), Duration::from_secs(150));
    assert_eq!(JobKind::Audio.deadline(), Duration::from_secs(240));
}

#[test]
fn memory_reservation_for_audio_is_three_times_32_plus_8_mib_units() {
    assert_eq!(
        reservation_units_for_kind(JobKind::Audio, 1, 0).unwrap(),
        1920
    );
    assert_eq!(
        reservation_units_for_kind(JobKind::Audio, 1, 3).unwrap(),
        1920
    );
    assert!(reservation_units_for_kind(JobKind::Audio, 2, 0).is_err());
    assert!(reservation_units_for_kind(JobKind::Audio, 1, 4).is_err());
}

#[test]
fn catalog_per_kind_resolves_boolean_and_range_defaults_honors_person_chips_and_refuses_unavailable_model(
) {
    let raw = json!({
        "default": "openrouter:google/lyria-3-pro-preview",
        "models": [{
            "ref": "openrouter:google/lyria-3-pro-preview",
            "max_refs": 0,
            "params": {
                "length_s": {"type": "range", "min": 5, "max": 180, "default": "60"},
                "instrumental": {"type": "boolean", "default": "true"}
            }
        }]
    });
    let parsed = catalog::parse(&raw).unwrap();
    let resolved = catalog::resolve_for_kind(
        "music",
        &parsed,
        None,
        &Saved::default(),
        &PersonChips::default(),
        "create",
        0,
        &Map::new(),
    )
    .unwrap();
    assert_eq!(resolved.model, "openrouter:google/lyria-3-pro-preview");
    assert_eq!(resolved.params.get("length_s"), Some(&json!(60)));
    assert_eq!(resolved.params.get("instrumental"), Some(&json!(true)));

    let mut saved_params = Map::new();
    saved_params.insert("length_s".into(), json!(90));
    saved_params.insert("instrumental".into(), json!(false));
    let mut person_params = Map::new();
    person_params.insert("instrumental".into(), json!(true));
    let saved = Saved {
        model: Some("openrouter:google/lyria-3-pro-preview".into()),
        params: saved_params,
    };
    let chips = PersonChips {
        model: None,
        params: person_params,
        set_by_person: vec!["instrumental".into()],
    };
    let mut agent_req = Map::new();
    agent_req.insert("length_s".into(), json!(30));
    agent_req.insert("instrumental".into(), json!(false));
    let precedence = catalog::resolve_for_kind(
        "music", &parsed, None, &saved, &chips, "create", 0, &agent_req,
    )
    .unwrap();
    assert_eq!(precedence.params.get("length_s"), Some(&json!(30)));
    assert_eq!(precedence.params.get("instrumental"), Some(&json!(true)));

    let bad_explicit = catalog::resolve_for_kind(
        "music",
        &parsed,
        Some("openrouter:missing/paid-audio"),
        &Saved::default(),
        &PersonChips::default(),
        "create",
        0,
        &Map::new(),
    );
    assert_eq!(bad_explicit.err().unwrap().code, "model_not_allowed");

    let bad_saved = Saved {
        model: Some("openrouter:retired/paid-audio".into()),
        params: Map::new(),
    };
    let refused_saved = catalog::resolve_for_kind(
        "music",
        &parsed,
        None,
        &bad_saved,
        &PersonChips::default(),
        "create",
        0,
        &Map::new(),
    );
    assert_eq!(refused_saved.err().unwrap().code, "model_not_allowed");
}

#[tokio::test]
async fn audio_drive_streams_to_part_installs_cas_blob_records_trim_fallback_and_completes() {
    let (client, server) = stream_server(StreamReply {
        status: 200,
        content_type: "audio/mpeg",
        extra_headers: vec![
            ("X-Exec-Generation-Id", "gw_audio_1"),
            ("X-Exec-Model", "google/lyria-3-pro-preview"),
        ],
        chunks: vec![vec![0x49, 0x44, 0x33, 0x04], vec![0xFF, 0xFB, 0x90, 0x64]],
        chunked: true,
        declared_len: None,
    });
    let harness = DiskAudioHarness::new(client, 60_080);
    let mut params = Map::new();
    params.insert("length_s".into(), json!(15));
    params.insert("instrumental".into(), json!(true));
    let plan = music_plan("Warm analog synth pulse", params, Some(15));
    let mut settlement = AudioSettlement::default();
    drive_audio(
        &ok_fences(),
        &harness,
        "gen_audio_ok",
        future_deadline(),
        &plan,
        &mut settlement,
    )
    .await
    .unwrap();
    server.join().unwrap();

    assert!(harness.saw_part_mid_stream.load(Ordering::Acquire));
    assert!(harness.blob_existed_before_complete.load(Ordering::Acquire));
    let files = harness.media_files_recursive();
    assert_eq!(files.len(), 1);
    assert!(files
        .iter()
        .all(|p| !p.to_string_lossy().ends_with(".part")));

    let complete = harness.completed.lock().unwrap().clone().unwrap();
    let out = &complete["outputs"][0];
    let hash = out["hash"].as_str().unwrap();
    assert!(sha1_hex(hash));
    assert_eq!(out["kind"], "audio");
    assert_eq!(out["ext"], "mp3");
    assert_eq!(out["durationMs"], 60_080);
    assert_eq!(out["trimOutMs"], 15_000);
    assert_eq!(out["fadeOutMs"], 1_000);
    assert_eq!(harness.derived_peaks.lock().unwrap().as_slice(), &[hash]);
}

#[tokio::test]
async fn oversize_audio_stream_over_32_mib_aborts_and_removes_staging_part() {
    let (client, server) = stream_server(StreamReply {
        status: 200,
        content_type: "audio/mpeg",
        extra_headers: vec![],
        chunks: vec![vec![0x55_u8; 4 * 1024 * 1024]; 9],
        chunked: true,
        declared_len: None,
    });
    let harness = DiskAudioHarness::new(client, 30_000);
    let mut settlement = AudioSettlement::default();
    let err = drive_audio(
        &ok_fences(),
        &harness,
        "gen_audio_big",
        future_deadline(),
        &music_plan("Oversized", Map::new(), None),
        &mut settlement,
    )
    .await
    .unwrap_err();
    let _ = server.join();
    assert_eq!(err.code, "audio_too_large");
    assert!(harness.media_files_recursive().is_empty());
}

#[tokio::test]
async fn non_audio_content_type_is_refused_with_zero_blobs_written() {
    let (client, server) = stream_server(StreamReply {
        status: 200,
        content_type: "text/html; charset=utf-8",
        extra_headers: vec![],
        chunks: vec![b"<html>not audio</html>".to_vec()],
        chunked: false,
        declared_len: None,
    });
    let harness = DiskAudioHarness::new(client, 10_000);
    let mut settlement = AudioSettlement::default();
    let err = drive_audio(
        &ok_fences(),
        &harness,
        "gen_audio_html",
        future_deadline(),
        &music_plan("Whoosh", Map::new(), None),
        &mut settlement,
    )
    .await
    .unwrap_err();
    server.join().unwrap();
    assert_eq!(err.code, "invalid_audio_response");
    assert!(!harness.saw_part_mid_stream.load(Ordering::Acquire));
    assert!(harness.media_files_recursive().is_empty());
}

#[tokio::test]
async fn cancel_mid_stream_deletes_staging_part_and_leaves_no_partial_blob() {
    let (client, server) = stream_server(StreamReply {
        status: 200,
        content_type: "audio/wav",
        extra_headers: vec![],
        chunks: vec![vec![1_u8; 4096], vec![2_u8; 4096], vec![3_u8; 4096]],
        chunked: true,
        declared_len: None,
    });
    let mut harness = DiskAudioHarness::new(client, 12_000);
    harness.cancel_after_chunks = Some(1);
    let mut settlement = AudioSettlement::default();
    let err = drive_audio(
        &ok_fences(),
        &harness,
        "gen_audio_cancel",
        future_deadline(),
        &music_plan("Cancel mid stream", Map::new(), None),
        &mut settlement,
    )
    .await
    .unwrap_err();
    let _ = server.join();
    assert_eq!(err.code, "unavailable");
    assert!(harness.saw_part_mid_stream.load(Ordering::Acquire));
    assert!(harness.media_files_recursive().is_empty());
}

#[tokio::test]
async fn failure_after_payment_retains_gateway_job_id_in_settlement() {
    let (client, server) = stream_server(StreamReply {
        status: 200,
        content_type: "audio/mpeg",
        extra_headers: vec![("X-Exec-Generation-Id", "gw_paid_77")],
        chunks: vec![vec![0x49, 0x44, 0x33, 0x04]],
        chunked: false,
        declared_len: None,
    });
    let mut harness = DiskAudioHarness::new(client, 5_000);
    harness.fail_probe = true;
    let mut settlement = AudioSettlement::default();
    let res = drive_audio(
        &ok_fences(),
        &harness,
        "gen_audio_fail_paid",
        future_deadline(),
        &music_plan("Paid then probe fails", Map::new(), None),
        &mut settlement,
    )
    .await;
    server.join().unwrap();
    assert!(res.is_err());
    assert_eq!(settlement.job_id.as_deref(), Some("gw_paid_77"));
    assert!(harness.media_files_recursive().is_empty());
}
