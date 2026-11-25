//! begin.rs and settings.rs reply-boundary tests (declared as `begin_settings_tests`).
//! New interfaces: no earlier behavior exists to be RED against.
use serde_json::json;

use super::{begin, job::JobKind, settings};

const HASH: &str = "0123456789abcdef0123456789abcdef01234567";

#[test]
fn request_parsing_bounds_count_prompt_refs_and_unknown_fields() {
    assert_eq!(
        begin::parse_for_tests(&json!({"prompt":"sunrise"})).unwrap(),
        1
    );
    assert_eq!(
        begin::parse_for_tests(&json!({"prompt":"x","count":4})).unwrap(),
        4
    );
    for bad in [
        json!({"prompt":""}),
        json!({"prompt":"   "}),
        json!({"prompt":"x","count":0}),
        json!({"prompt":"x","count":5}),
        json!({"prompt":"x","refs":["a","b","c","d","e"]}),
        json!({"prompt":"x","target":"t".repeat(129)}),
        json!({"prompt":"x","principal":"user_other"}),
        json!({"prompt":"y".repeat(4001)}),
        json!({"count":1}),
    ] {
        assert!(begin::parse_for_tests(&bad).is_err(), "{bad}");
    }
}

#[test]
fn a_confirmed_begin_needs_one_placeholder_per_image_and_one_stored_ref_per_reference() {
    let reply = json!({"placeholders":["n1","n2"],"refs":[{"hash":HASH,"ext":"png"}]});
    let (placeholders, refs) = begin::confirm_for_tests(&reply, 2, 1).unwrap();
    assert_eq!(placeholders, ["n1", "n2"]);
    assert_eq!(refs, [(HASH.to_owned(), "png".to_owned())]);
    assert!(begin::confirm_for_tests(&reply, 3, 1).is_err());
    assert!(begin::confirm_for_tests(&reply, 2, 0).is_err());
    let bad_ref = json!({"placeholders":["n1"],"refs":[{"hash":"zz","ext":"png"}]});
    assert!(begin::confirm_for_tests(&bad_ref, 1, 1).is_err());
    assert!(begin::confirm_for_tests(&json!({"placeholders":[7],"refs":[]}), 1, 0).is_err());
}

#[test]
fn an_audio_begin_requires_a_timeline_clip_and_zero_canvas_placeholders() {
    let audio = json!({"placeholders":[],"clip":"timeline_clip","refs":[]});
    let (placeholders, refs) = begin::confirm_for_kind(JobKind::Audio, &audio, 1, 0).unwrap();
    assert!(placeholders.is_empty() && refs.is_empty());
    for bad in [
        json!({"placeholders":[],"refs":[]}),
        json!({"placeholders":[],"clip":"","refs":[]}),
        json!({"placeholders":["canvas_node"],"clip":"timeline_clip","refs":[]}),
    ] {
        assert!(begin::confirm_for_kind(JobKind::Audio, &bad, 1, 0).is_err());
    }
}

#[test]
fn saved_settings_accept_exactly_the_recorded_fields_and_types() {
    let none = settings::parse(&json!({})).unwrap();
    assert!(none.model.is_none() && none.params.is_empty());
    let full = json!({"model":"m".repeat(256),"params":{"resolution":"1K","aspect_ratio":"16:9","quality":"high","seed":-7}});
    let saved = settings::parse(&full).unwrap();
    assert_eq!(saved.model.as_deref().map(str::len), Some(256));
    assert_eq!(saved.params.len(), 4);
    assert_eq!(saved.params["seed"], -7);
    let only_model = settings::parse(&json!({"model":"a"})).unwrap();
    assert!(only_model.params.is_empty());
    assert!(settings::parse(&json!({"params":{}}))
        .unwrap()
        .params
        .is_empty());
}

#[test]
fn text_bounds_count_utf16_code_units_not_bytes_or_scalars() {
    let emoji_256 = "\u{1F600}".repeat(128); // 128 scalars, 512 bytes, 256 UTF-16 units
    let emoji_257 = format!("{emoji_256}a"); // 257 units
    let accented_256 = "\u{e9}".repeat(256); // 512 bytes, 256 units
    let accented_257 = "\u{e9}".repeat(257);
    for ok in [&emoji_256, &accented_256] {
        assert!(settings::parse(&json!({"model":ok})).is_ok());
        assert!(settings::parse(&json!({"params":{"quality":ok}})).is_ok());
    }
    for bad in [&emoji_257, &accented_257] {
        assert!(settings::parse(&json!({"model":bad})).is_err());
        assert!(settings::parse(&json!({"params":{"resolution":bad}})).is_err());
    }
}

#[test]
fn saved_settings_refuse_any_other_field_type_or_bound() {
    for bad in [
        json!([]),
        json!({"saved":{}}),
        json!({"model":""}),
        json!({"model":"m".repeat(257)}),
        json!({"model":7}),
        json!({"params":[1]}),
        json!({"params":null}),
        json!({"params":{"seed":"7"}}),
        json!({"params":{"seed":1.5}}),
        json!({"params":{"seed":9_007_199_254_740_992_i64}}),
        json!({"params":{"resolution":2}}),
        json!({"params":{"quality":""}}),
        json!({"params":{"aspect_ratio":"x".repeat(257)}}),
        json!({"params":{"unknown":"x"}}),
        json!({"params":{"a":1,"b":2,"c":3,"d":4,"e":5}}),
    ] {
        assert!(settings::parse(&bad).is_err(), "{bad}");
    }
}

#[test]
fn exact_placement_accepts_two_finite_numbers_and_excludes_every_other_placement() {
    assert_eq!(
        begin::parse_for_tests(&json!({"prompt":"x","at":{"x":10,"y":-2.5}})).unwrap(),
        1
    );
    assert!(begin::parse_for_tests(&json!({"prompt":"x","refs":["a"],"at":{"x":0,"y":0}})).is_ok());
    for bad in [
        json!({"prompt":"x","at":{"x":1}}),
        json!({"prompt":"x","at":{"x":"1","y":2}}),
        json!({"prompt":"x","at":{"x":1,"y":2,"z":3}}),
        json!({"prompt":"x","at":[1,2]}),
        json!({"prompt":"x","at":{"x":1,"y":2},"target":"t"}),
        json!({"prompt":"x","at":{"x":1,"y":2},"near":"n"}),
        json!({"prompt":"x","at":{"x":1,"y":2},"group":"g"}),
    ] {
        assert!(begin::parse_for_tests(&bad).is_err(), "{bad}");
    }
}
