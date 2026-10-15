//! Specification tests for the two strict Canvas event validators (contracts 4.3 and 12.4.2). New ports:
//! these are not fail-before-fix proofs.
use serde_json::{json, Value};

use super::{activity_event, generation_event};

fn generation(extra: Value) -> Value {
    let mut base = json!({"projectId":"cp_test","generationId":"g1","state":"pending","done":0,"total":2,
        "model":"openrouter:google/gemini-3-pro-image","runId":"run-1"});
    for (key, value) in extra.as_object().cloned().unwrap_or_default() {
        base[key] = value;
    }
    base
}

#[test]
fn a_valid_generation_event_passes_with_or_without_a_run_id() {
    assert!(generation_event(&generation(json!({}))).is_ok());
    let mut person = generation(json!({}));
    person.as_object_mut().unwrap().remove("runId");
    assert!(
        generation_event(&person).is_ok(),
        "a person generation omits runId"
    );
    for state in ["pending", "running", "done", "failed", "cancelled"] {
        assert!(
            generation_event(&generation(json!({"state": state}))).is_ok(),
            "{state}"
        );
    }
}

#[test]
fn counts_are_safe_integers_with_done_at_most_total_at_most_four() {
    assert!(generation_event(&generation(json!({"done":4,"total":4}))).is_ok());
    assert!(generation_event(&generation(json!({"done":0,"total":0}))).is_ok());
    for bad in [
        json!({"done":3,"total":2}),
        json!({"total":5}),
        json!({"done":-1}),
        json!({"done":1.5}),
        json!({"done":"1"}),
        json!({"total":9_007_199_254_740_993_u64}),
        json!({"done":null}),
    ] {
        assert!(generation_event(&generation(bad.clone())).is_err(), "{bad}");
    }
}

#[test]
fn the_model_is_required_nonblank_and_at_most_256_utf8_bytes() {
    assert!(
        generation_event(&generation(json!({"model":"x".repeat(256)}))).is_ok(),
        "256 bytes is the exact bound"
    );
    assert!(generation_event(&generation(json!({"model":"x".repeat(257)}))).is_err());
    assert!(
        generation_event(&generation(json!({"model":"\u{e9}".repeat(129)}))).is_err(),
        "258 bytes in 129 characters"
    );
    assert!(
        generation_event(&generation(json!({"model":"\u{e9}".repeat(128)}))).is_ok(),
        "256 bytes in 128 characters"
    );
    for blank in [
        json!({"model":""}),
        json!({"model":"   "}),
        json!({"model":7}),
        json!({"model":null}),
    ] {
        assert!(generation_event(&generation(blank)).is_err());
    }
    let mut missing = generation(json!({}));
    missing.as_object_mut().unwrap().remove("model");
    assert!(
        generation_event(&missing).is_err(),
        "native never infers a model"
    );
}

#[test]
fn unknown_keys_states_and_identities_are_refused() {
    for bad in [
        json!({"state":"exploded"}),
        json!({"extra":1}),
        json!({"seq":3}),
        json!({"generationId":""}),
        json!({"generationId":"g".repeat(129)}),
        json!({"projectId":7}),
        json!({"runId":""}),
        json!({"runId":null}),
    ] {
        assert!(generation_event(&generation(bad.clone())).is_err(), "{bad}");
    }
    let mut no_project = generation(json!({}));
    no_project.as_object_mut().unwrap().remove("projectId");
    assert!(
        generation_event(&no_project).is_err(),
        "the Host's projectId must be present before a verbatim forward"
    );
    assert!(generation_event(&json!([])).is_err() && generation_event(&json!("x")).is_err());
}

fn activity(extra: Value) -> Value {
    let mut base = json!({"projectId":"cp_test","runId":"run-1","callId":"call-1","tool":"canvas_render_jsx",
        "effect":"write","state":"started"});
    for (key, value) in extra.as_object().cloned().unwrap_or_default() {
        base[key] = value;
    }
    base
}

#[test]
fn activity_effect_is_the_descriptor_effect_read_write_or_external() {
    assert!(activity_event(&activity(json!({}))).is_ok());
    for (tool, effect) in [
        ("canvas_list", "read"),
        ("canvas_open", "write"),
        ("canvas_read", "read"),
        ("canvas_render_jsx", "write"),
        ("canvas_generation_status", "read"),
        ("canvas_generate_image", "external"),
    ] {
        assert!(
            activity_event(&activity(json!({"tool":tool,"effect":effect}))).is_ok(),
            "{tool} {effect}"
        );
    }
    assert!(activity_event(&activity(json!({"state":"finished"}))).is_ok());
}

#[test]
fn activity_has_no_generate_effect_and_never_contradicts_the_descriptor() {
    for bad in [
        json!({"tool":"canvas_generate_image","effect":"generate"}),
        json!({"tool":"canvas_read","effect":"write"}),
        json!({"tool":"canvas_render_jsx","effect":"read"}),
        json!({"effect":"execute"}),
        json!({"effect":null}),
        json!({"tool":"browser_read","effect":"read"}),
        json!({"tool":"canvas_eval"}),
        json!({"state":"running"}),
        json!({"callId":""}),
        json!({"callId":"c".repeat(513)}),
        json!({"runId":""}),
        json!({"extra":true}),
        json!({"arguments":{}}),
        json!({"token":"x"}),
    ] {
        assert!(activity_event(&activity(bad.clone())).is_err(), "{bad}");
    }
    let mut short = activity(json!({}));
    short.as_object_mut().unwrap().remove("callId");
    assert!(activity_event(&short).is_err(), "exactly the six keys");
}
