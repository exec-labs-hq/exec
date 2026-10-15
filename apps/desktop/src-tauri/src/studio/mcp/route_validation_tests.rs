//! Owning strictness tests for `route` (contracts 3.1/3.2/3.6/3.8), a child of `route_tests`.
use serde_json::{json, Value};

use super::{args, route};

// ---- F2: contracts 3.1/3.2/3.6/3.8 strictness (wrong-typed layout/child; foreign variable-variant fields) ----

#[test]
fn layout_or_child_of_the_wrong_type_is_refused_not_skipped() {
    let cases = [
        (
            "string layout, valid child",
            json!({"layout": "HORIZONTAL", "child": {"grow": 1}}),
        ),
        (
            "number layout, valid child",
            json!({"layout": 5, "child": {"grow": 1}}),
        ),
        (
            "array layout, valid child",
            json!({"layout": [], "child": {"grow": 1}}),
        ),
        (
            "null layout, valid child",
            json!({"layout": null, "child": {"grow": 1}}),
        ),
        (
            "valid layout, string child",
            json!({"layout": {"direction": "HORIZONTAL"}, "child": "FILL"}),
        ),
        (
            "valid layout, number child",
            json!({"layout": {"direction": "HORIZONTAL"}, "child": 3}),
        ),
        (
            "valid layout, array child",
            json!({"layout": {"direction": "HORIZONTAL"}, "child": [1]}),
        ),
        (
            "valid layout, null child",
            json!({"layout": {"direction": "HORIZONTAL"}, "child": null}),
        ),
    ];
    let mut accepted = Vec::new();
    for (label, fields) in cases {
        let mut request = args(json!({"canvas": "c", "id": "1:2"}));
        request.extend(fields.as_object().unwrap().clone());
        if route("canvas_set_layout", &request).is_ok() {
            accepted.push(label);
        }
    }
    assert!(
        accepted.is_empty(),
        "wrongly typed layout/child was silently accepted: {accepted:?}"
    );
}

#[test]
fn variable_requests_refuse_fields_that_belong_to_other_actions() {
    let base = |action: &str, fields: Value| {
        let mut request = args(json!({"canvas": "c", "action": action}));
        request.extend(fields.as_object().unwrap().clone());
        request
    };
    let cases = [
        ("list + name", base("list", json!({"name": "x"}))),
        ("list + value", base("list", json!({"value": "x"}))),
        ("list + id", base("list", json!({"id": "v1"}))),
        ("list + run_id", base("list", json!({"run_id": "r"}))),
        (
            "create + id",
            base("create", json!({"name": "n", "type": "COLOR", "id": "v1"})),
        ),
        (
            "create + mode",
            base("create", json!({"name": "n", "type": "COLOR", "mode": "m"})),
        ),
        (
            "create + node_id",
            base(
                "create",
                json!({"name": "n", "type": "COLOR", "node_id": "1:2"}),
            ),
        ),
        (
            "create + variable_id",
            base(
                "create",
                json!({"name": "n", "type": "COLOR", "variable_id": "v1"}),
            ),
        ),
        (
            "set + collection_id",
            base(
                "set",
                json!({"id": "v1", "mode": "m", "value": "1", "collection_id": "col"}),
            ),
        ),
        (
            "set + name",
            base(
                "set",
                json!({"id": "v1", "mode": "m", "value": "1", "name": "n"}),
            ),
        ),
        (
            "set + type",
            base(
                "set",
                json!({"id": "v1", "mode": "m", "value": "1", "type": "FLOAT"}),
            ),
        ),
        (
            "bind + value",
            base(
                "bind",
                json!({"node_id": "1:2", "field": "text", "variable_id": "v1", "value": "x"}),
            ),
        ),
        (
            "bind + id",
            base(
                "bind",
                json!({"node_id": "1:2", "field": "text", "variable_id": "v1", "id": "v2"}),
            ),
        ),
        (
            "unbind + variable_id",
            base(
                "unbind",
                json!({"node_id": "1:2", "field": "text", "variable_id": "v1"}),
            ),
        ),
        (
            "unbind + name",
            base(
                "unbind",
                json!({"node_id": "1:2", "field": "text", "name": "n"}),
            ),
        ),
    ];
    let mut accepted = Vec::new();
    for (label, request) in cases {
        if route("canvas_variables", &request).is_ok() {
            accepted.push(label);
        }
    }
    assert!(
        accepted.is_empty(),
        "foreign variable fields were silently dropped: {accepted:?}"
    );
}

#[test]
fn valid_layout_child_and_variable_requests_still_route() {
    let layout_ok = [
        json!({"layout": {"direction": "HORIZONTAL"}}),
        json!({"layout": {"direction": "HORIZONTAL"}, "child": {"grow": 1}}),
        json!({"layout": {}, "child": {"grow": 1}}),
        json!({"layout": {"spacing": 4}, "child": {}}),
    ];
    for fields in layout_ok {
        let mut request = args(json!({"canvas": "c", "id": "1:2"}));
        request.extend(fields.as_object().unwrap().clone());
        assert!(route("canvas_set_layout", &request).is_ok(), "{fields}");
    }
    let variables_ok = [
        json!({"action": "list"}),
        json!({"action": "list", "type": "COLOR"}),
        json!({"action": "create", "name": "n", "type": "FLOAT"}),
        json!({"action": "create", "name": "n", "type": "FLOAT", "collection_id": "col", "value": "1", "run_id": "r"}),
        json!({"action": "set", "id": "v1", "mode": "m", "value": "1", "run_id": "r"}),
        json!({"action": "bind", "node_id": "1:2", "field": "text", "variable_id": "v1", "run_id": "r"}),
        json!({"action": "unbind", "node_id": "1:2", "field": "text", "run_id": "r"}),
    ];
    for fields in variables_ok {
        let mut request = args(json!({"canvas": "c"}));
        request.extend(fields.as_object().unwrap().clone());
        assert!(route("canvas_variables", &request).is_ok(), "{fields}");
    }
}
