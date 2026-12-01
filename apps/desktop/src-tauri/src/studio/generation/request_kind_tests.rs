use super::Start;
use serde_json::json;

#[test]
fn a_fresh_request_names_only_a_known_kind_and_a_retry_names_none() {
    for kind in ["image", "voice", "music", "sfx", "transcribe"] {
        assert_eq!(Start::Fresh(json!({"kind": kind})).requested_kind(), kind);
    }
    for unknown in [
        json!({}),
        json!({"kind": "../etc"}),
        json!({"kind": 5}),
        json!({"kind": ""}),
    ] {
        assert_eq!(Start::Fresh(unknown).requested_kind(), "");
    }
    assert_eq!(Start::Retry("gen_1".into()).requested_kind(), "");
}
