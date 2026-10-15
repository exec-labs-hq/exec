use serde_json::{json, Value};

use super::status;

#[test]
fn status_validation_enforces_done_total_and_state_invariants() {
    let ok = |value: Value| status::valid(&value);
    assert!(ok(json!({"state":"running","done":1,"total":2})));
    assert!(ok(
        json!({"state":"done","done":2,"total":2,"nodeIds":["a","b"]})
    ));
    assert!(!ok(json!({"state":"done","done":1,"total":2})));
    assert!(!ok(json!({"state":"running","done":3,"total":2})));
    assert!(!ok(json!({"state":"running","done":0,"total":5})));
    assert!(!ok(json!({"state":"mystery","done":0,"total":1})));
    assert!(!ok(json!({"state":"pending","done":0})));
    assert!(status::is_terminal(&json!({"state":"cancelled"})));
    assert!(status::is_terminal(&json!({"state":"failed"})));
    assert!(!status::is_terminal(&json!({"state":"running"})));
}

#[test]
fn partial_status_requires_a_failed_incomplete_batch_and_actual_delivered_node_ids() {
    let valid = json!({"state":"failed","done":1,"total":2,"partial":true,"nodeIds":["paid"]});
    assert!(status::valid(&valid));
    for (key, value) in [
        ("partial", json!(false)),
        ("partial", json!("true")),
        ("partial", Value::Null),
        ("state", json!("running")),
        ("state", json!("done")),
        ("done", json!(0)),
        ("done", json!(2)),
        ("nodeIds", json!([])),
        ("nodeIds", json!(["paid", "missing"])),
        ("nodeIds", json!([1])),
    ] {
        let mut invalid = valid.clone();
        invalid[key] = value;
        assert!(
            !status::valid(&invalid),
            "accepted invalid {key}: {invalid}"
        );
    }
    let mut missing = valid;
    missing.as_object_mut().unwrap().remove("nodeIds");
    assert!(!status::valid(&missing));
    assert!(status::valid(&json!({"state":"failed","done":0,"total":2})));
}
