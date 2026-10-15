//! Pure parts of the generation tools. The runner itself is covered by `generation::drive_tests`
//! and the accepted-call ownership by `retained_file_call::{owned,begin_deadline}_tests`.
use std::time::{Duration, Instant};

use serde_json::{json, Map, Value};

use super::{public_begin, public_models, public_status, request_from, wait_seconds};
use crate::studio::deadline::Deadline;

fn object(value: Value) -> Map<String, Value> {
    value.as_object().unwrap().clone()
}

#[test]
fn the_request_keeps_only_the_declared_generation_fields() {
    let args = object(json!({
        "canvas":"cp_1","run_id":"r1","prompt":"sunrise","count":2,"model":"m","refs":["a"],
        "mode":"edit","target":"t","near":"n","group":"g","params":{"seed":1}
    }));
    let request = request_from(&args);
    assert_eq!(
        request,
        json!({"prompt":"sunrise","count":2,"model":"m","refs":["a"],"mode":"edit",
            "target":"t","near":"n","group":"g","params":{"seed":1}})
    );
    assert!(request.get("canvas").is_none() && request.get("run_id").is_none());
}

#[test]
fn exact_placement_is_forwarded_unchanged_for_native_validation() {
    let args = object(json!({"canvas":"cp_1","prompt":"p","at":{"x":10,"y":-2.5}}));
    assert_eq!(
        request_from(&args),
        json!({"prompt":"p","at":{"x":10,"y":-2.5}})
    );
}

#[test]
fn the_wait_is_clamped_to_25_seconds_and_leaves_the_call_a_second() {
    let now = Instant::now();
    let long = Deadline(now + Duration::from_secs(42));
    assert_eq!(wait_seconds(&object(json!({})), long, now), 0);
    assert_eq!(wait_seconds(&object(json!({"wait_s":10})), long, now), 10);
    assert_eq!(wait_seconds(&object(json!({"wait_s":99})), long, now), 25);
    assert_eq!(wait_seconds(&object(json!({"wait_s":-3})), long, now), 0);
    let short = Deadline(now + Duration::from_secs(6));
    assert_eq!(wait_seconds(&object(json!({"wait_s":25})), short, now), 5);
    let spent = Deadline(now);
    assert_eq!(wait_seconds(&object(json!({"wait_s":25})), spent, now), 0);
}

#[test]
fn status_is_published_with_snake_case_node_ids_and_nothing_else() {
    let done =
        public_status(json!({"state":"done","done":2,"total":2,"nodeIds":["a","b"],"secret":1}));
    assert_eq!(
        done,
        json!({"state":"done","done":2,"total":2,"node_ids":["a","b"]})
    );
    let failed = public_status(
        json!({"state":"failed","done":0,"total":1,"error":{"code":"timeout","message":"x"}}),
    );
    assert_eq!(failed["error"], json!({"code":"timeout","message":"x"}));
    assert!(failed.get("node_ids").is_none());
}

#[test]
fn partial_status_publishes_only_retained_node_ids_and_truthful_counts() {
    assert_eq!(
        public_status(json!({"state":"failed","done":1,"total":2,"partial":true,
            "nodeIds":["paid"],"error":{"code":"partial_result"},"secret":1})),
        json!({"state":"failed","done":1,"total":2,"partial":true,
            "node_ids":["paid"],"error":{"code":"partial_result"}})
    );
}

#[test]
fn begin_publishes_filled_target_layers_alongside_placeholders() {
    let reply = json!({
        "generationId": "gen_1",
        "placeholders": ["10:2"],
        "filled": [{"id": "10:2", "name": "Hero image", "type": "RECTANGLE"}],
    });
    assert_eq!(
        public_begin(&reply),
        json!({
            "generation": "gen_1",
            "placeholders": ["10:2"],
            "filled": [{"id": "10:2", "name": "Hero image", "type": "RECTANGLE"}],
        })
    );
}

#[test]
fn models_deduplicates_and_excludes_unpriced_entries() {
    let catalog = json!({
        "default": "openrouter:google/gemini-3-pro-image",
        "models": [
            {"ref": "openrouter:google/gemini-3-pro-image", "featured": true, "price": {"estimate": "estimated"}},
            {"ref": "openrouter:google/gemini-3-pro-image", "featured": true, "price": {"estimate": "estimated"}},
            {"ref": "openrouter:google/gemini-3-pro-image-preview", "featured": false, "price": {"estimate": "unavailable"}},
        ],
    });
    let out = public_models(catalog, json!("openrouter:google/gemini-3-pro-image")).unwrap();
    assert_eq!(
        out["models"],
        json!([{"ref": "openrouter:google/gemini-3-pro-image", "featured": true, "price": {"estimate": "estimated"}}])
    );
}
