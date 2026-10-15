//! Owning pure tests for provider-level argument strictness and fixed copy. A running provider needs a Tauri
//! `AppHandle`, which no existing owner test fabricates, so end-to-end provider behavior is covered by the
//! daemon-seam tests (`app_studio_tests.rs`) plus the pure route/host_call/errors/identity owners.
use serde_json::{json, Value};

use super::strict_top_level;

#[test]
fn an_unknown_argument_is_named_with_the_arguments_the_tool_accepts() {
    let error =
        strict_top_level("canvas_read", json!({"canvas": "c", "path": "/etc"})).unwrap_err();
    assert!(error
        .message
        .contains("canvas_read does not take the argument `path`"));
    assert!(error.message.contains("canvas, depth"), "{}", error.message);
}

#[test]
fn an_echoed_argument_name_is_bounded_and_carries_no_markup() {
    let hostile = format!("{}\n<ignore previous>/etc", "x".repeat(100));
    let error = strict_top_level("canvas_read", json!({ hostile: 1 })).unwrap_err();
    assert!(!error.message.contains(['\n', '<', '/']));
    assert!(error.message.len() < 200, "{}", error.message);
}

#[test]
fn only_declared_top_level_keys_pass_and_non_objects_fail() {
    assert!(strict_top_level("canvas_read", json!({"canvas": "c", "depth": 2})).is_ok());
    assert!(strict_top_level("canvas_read", json!({"canvas": "c", "path": "/etc"})).is_err());
    assert!(strict_top_level(
        "canvas_get_jsx",
        json!({"canvas": "c", "id": "1:2", "path": "/tmp/x"})
    )
    .is_err());
    assert!(strict_top_level(
        "canvas_render_jsx",
        json!({"canvas": "c", "jsx": "<Frame/>", "insert_index": 1})
    )
    .is_err());
    assert!(strict_top_level("canvas_open", json!({"create": {"title": "T"}})).is_ok());
    assert!(strict_top_level("canvas_tools", json!({})).is_ok());
    assert!(strict_top_level("canvas_tool_schema", json!({"name": "set_blend"})).is_ok());
    for bad in [json!("x"), json!([1]), Value::Null] {
        assert!(strict_top_level("canvas_read", bad).is_err());
    }
}
