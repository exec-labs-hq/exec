use serde_json::{json, Value};

use super::{generation_project_call::project_request_from, public_begin, public_status};
use crate::studio::mcp::{provider::strict_top_level, schemas::descriptors};

fn request(value: Value) -> Result<Value, exec_domain::reliability::ServiceError> {
    project_request_from(value.as_object().expect("request is an object"))
}

#[test]
fn video_generate_declares_new_take_identity_and_keeps_placement_out_of_the_public_api() {
    let tool = descriptors()
        .into_iter()
        .find(|entry| entry.name == "video_generate")
        .expect("video_generate descriptor");
    assert_eq!(
        tool.input_schema["required"],
        json!(["canvas", "kind", "request_id"])
    );
    assert_eq!(
        tool.input_schema["properties"]["kind"]["enum"],
        json!(["image", "music", "sfx", "voice"])
    );
    assert_eq!(
        tool.input_schema["properties"]["request_id"]["maxLength"],
        128
    );
    for field in ["place", "at", "target", "assetOnly", "count", "requestId"] {
        let mut call = json!({"canvas":"cp_1","kind":"image","prompt":"An abstract ribbon","request_id":"intro-art-v1"});
        call[field] = json!(true);
        assert!(strict_top_level("video_generate", call).is_err(), "{field}");
    }
}

#[test]
fn video_generate_normalizes_all_media_kinds_without_mutating_the_cut() {
    for kind in ["image", "music", "sfx"] {
        let actual = request(json!({
            "canvas":"cp_1","run_id":"run-1","kind":kind,"request_id":"intro-v1",
            "prompt":"A soft blue pulse","model":"test:model","params":{"seed":32}
        }))
        .expect("valid generation");
        assert_eq!(
            actual,
            json!({
                "kind":kind,"prompt":"A soft blue pulse","model":"test:model","params":{"seed":32},
                "requestId":"intro-v1","assetOnly":true,"count":1
            })
        );
    }
    assert_eq!(
        request(json!({
            "canvas":"cp_1","kind":"voice","request_id":"outro_v2","text":"See you soon.","reference":"cue_1"
        })).expect("valid voice generation"),
        json!({"kind":"voice","text":"See you soon.","refs":["cue_1"],"requestId":"outro_v2","assetOnly":true,"count":1})
    );
}

#[test]
fn video_generate_refuses_wrong_media_inputs_and_unsafe_job_keys_before_admission() {
    for invalid in [
        json!({"kind":"image","prompt":"Art"}),
        json!({"kind":"image","prompt":"Art","request_id":"../out"}),
        json!({"kind":"image","prompt":"Art","request_id":"a".repeat(129)}),
        json!({"kind":"image","prompt":" ","request_id":"a"}),
        json!({"kind":"image","prompt":"Art","ref":"cue_1","text":"No","request_id":"a"}),
        json!({"kind":"sfx","prompt":"Tick","reference":"1","request_id":"a"}),
        json!({"kind":"music","prompt":"Tick","place":{"start":0},"request_id":"a"}),
        json!({"kind":"voice","prompt":"Tune","request_id":"a"}),
        json!({"kind":"transcribe","request_id":"a"}),
    ] {
        assert!(request(invalid).is_err());
    }
}

#[test]
fn a_reused_request_id_with_changed_inputs_is_a_fixed_public_conflict() {
    let host = crate::studio::host::errors::response(&json!({
        "code":"generation_request_conflict","message":"Sensitive details"
    }));
    let error = crate::studio::mcp::errors::tool(&host);
    assert_eq!(error.code, exec_mcp_protocol::tool::ErrorCode::Conflict);
    assert!(error.message.contains("Use a new ID"));
    assert!(!error.message.contains("Sensitive details"));
}

#[test]
fn video_generate_only_publishes_result_fields_and_registered_assets() {
    let assets = json!([{"hash":"a".repeat(64),"ext":"m4a","mime":"audio/mp4","durationMs":615}]);
    assert_eq!(
        public_begin(
            &json!({"generationId":"gen_1","placeholders":[],"assets":assets,"private":"no"})
        ),
        json!({"generation":"gen_1","placeholders":[],"filled":[],"assets":assets})
    );
    assert_eq!(
        public_status(
            json!({"state":"done","done":1,"total":1,"kind":"sfx","assets":assets,"private":"no"})
        ),
        json!({"state":"done","done":1,"total":1,"kind":"sfx","assets":assets})
    );
}
