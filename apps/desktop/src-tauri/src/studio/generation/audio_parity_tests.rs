#![allow(clippy::unwrap_used, clippy::expect_used)]
//! Fail-before-fix parity tests for SL10 audit items:
//! 1. `begin::requested_length_s` reads `resolved.params["length_s"]` (person chip / saved / default).
//! 2. `is_supported_audio_mime` & `audio_ext_for_content_type` match `AUDIO_EXTENSIONS` (`m4a, mp3, wav, aac, aiff`).
//! 3. `request::parse` supports `place.start` as integer frame or `"end"`, and `reference` mapped to `refs`.

use exec_domain::cloud_api::{send_authorized_stream, MediaProfile, Request};
use serde_json::{json, Map, Value};

use super::{
    audio_test_support::{stream_server, StreamReply},
    begin::requested_length_s,
    catalog::{self, PersonChips, Saved},
    effects_audio::audio_ext_for_content_type,
    request::{parse, Parsed},
};

fn obj(v: Value) -> Map<String, Value> {
    v.as_object().unwrap().clone()
}

#[test]
fn requested_length_s_honors_resolved_person_chip_and_saved_settings_over_raw_wire() {
    let raw_catalog = json!({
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
    let cat = catalog::parse(&raw_catalog).unwrap();

    // Case A: Person chip pins 15s while agent omits `params.length_s`.
    let raw_omit = json!({"kind": "music", "prompt": "Ambient synth"});
    let (wire_omit, count_omit) = parse(&raw_omit).unwrap();
    let parsed_omit = Parsed {
        wire: wire_omit,
        count: count_omit,
        retry_of: None,
    };
    let chips_15 = PersonChips {
        model: None,
        params: obj(json!({"length_s": 15})),
        set_by_person: vec!["length_s".into()],
    };
    let resolved_15 = catalog::resolve_for_kind(
        "music",
        &cat,
        None,
        &Saved::default(),
        &chips_15,
        "create",
        0,
        &Map::new(),
    )
    .unwrap();
    assert_eq!(requested_length_s(&parsed_omit, &resolved_15), Some(15));

    // Case B: Person chip pins 60s overriding agent's 15s -> must NOT trim at 15s!
    let raw_15 = json!({"kind": "music", "prompt": "Ambient synth", "params": {"length_s": 15}});
    let (wire_15, count_15) = parse(&raw_15).unwrap();
    let req_map = wire_15.params.clone().unwrap();
    let parsed_15 = Parsed {
        wire: wire_15,
        count: count_15,
        retry_of: None,
    };
    let chips_60 = PersonChips {
        model: None,
        params: obj(json!({"length_s": 60})),
        set_by_person: vec!["length_s".into()],
    };
    let resolved_60 = catalog::resolve_for_kind(
        "music",
        &cat,
        None,
        &Saved::default(),
        &chips_60,
        "create",
        0,
        &req_map,
    )
    .unwrap();
    assert_eq!(requested_length_s(&parsed_15, &resolved_60), Some(60));
}

#[tokio::test]
async fn audio_mime_and_extension_align_strictly_with_project_audio_extensions() {
    assert_eq!(audio_ext_for_content_type("audio/mpeg").unwrap(), "mp3");
    assert_eq!(audio_ext_for_content_type("audio/wav").unwrap(), "wav");
    assert_eq!(audio_ext_for_content_type("audio/mp4").unwrap(), "m4a");
    assert_eq!(audio_ext_for_content_type("audio/m4a").unwrap(), "m4a");
    assert_eq!(audio_ext_for_content_type("audio/aac").unwrap(), "aac");
    assert_eq!(audio_ext_for_content_type("audio/x-aac").unwrap(), "aac");
    assert_eq!(audio_ext_for_content_type("audio/aiff").unwrap(), "aiff");
    assert_eq!(audio_ext_for_content_type("audio/x-aiff").unwrap(), "aiff");

    for unsupported in ["audio/ogg", "audio/opus", "audio/flac", "audio/x-flac"] {
        assert!(
            audio_ext_for_content_type(unsupported).is_err(),
            "{unsupported} must be rejected"
        );
    }

    let (client, server) = stream_server(StreamReply {
        status: 200,
        content_type: "audio/ogg",
        extra_headers: vec![],
        chunks: vec![b"OggS".to_vec()],
        chunked: false,
        declared_len: None,
    });
    let profile = MediaProfile::audio_within(std::time::Duration::from_secs(30)).unwrap();
    let req = Request::post(&["v1", "media", "audio"], json!({"kind": "sfx"}))
        .and_then(|r| r.with_media_profile(profile))
        .unwrap();
    let err = send_authorized_stream(&client, "tok", req, || Ok(()), |_| Ok(()), || Ok(()))
        .await
        .unwrap_err();
    server.join().unwrap();
    assert_eq!(err.error.code, "invalid_audio_response");
}

#[test]
fn request_parse_accepts_place_start_end_or_frame_int_and_reference_node() {
    let (_, count_end) = parse(&json!({
        "kind": "music",
        "prompt": "Upbeat pulse",
        "place": {"track": "trk_music", "start": "end"}
    }))
    .unwrap();
    assert_eq!(count_end, 1);

    let (wire_frame, _) = parse(&json!({
        "kind": "voice",
        "text": "Hello world",
        "reference": "12:4",
        "place": {"track": "trk_voice", "start": 90}
    }))
    .unwrap();
    assert_eq!(wire_frame.refs, Some(vec!["12:4".to_owned()]));

    // Fractional frame and invalid start string are rejected.
    assert!(parse(&json!({
        "kind": "music",
        "prompt": "Upbeat pulse",
        "place": {"track": "trk_music", "start": 1.5}
    }))
    .is_err());
    assert!(parse(&json!({
        "kind": "music",
        "prompt": "Upbeat pulse",
        "place": {"track": "trk_music", "start": "later"}
    }))
    .is_err());
    assert!(parse(&json!({
        "kind": "music",
        "prompt": "Upbeat pulse",
        "reference": "12:4"
    }))
    .is_err());
}
