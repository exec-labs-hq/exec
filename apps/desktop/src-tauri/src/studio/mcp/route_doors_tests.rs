//! Owning pure tests for the discovery doors' routing. No app, host or network.
use serde_json::{json, Map, Value};

use crate::studio::mcp::route::{route, Call};

fn args(value: Value) -> Map<String, Value> {
    value.as_object().expect("object").clone()
}

#[test]
fn the_discovery_doors_route_to_the_host_and_only_the_apply_door_writes() {
    let listed = route(
        "canvas_tools",
        &args(json!({"canvas": "cp_1", "category": "Style"})),
    )
    .unwrap();
    let Call::Tool {
        tool,
        args: listed_args,
    } = listed.call
    else {
        panic!("tool call")
    };
    assert_eq!(
        (tool, listed_args, listed.mutating),
        ("tool_catalog", json!({"category": "Style"}), false)
    );
    let shown = route(
        "canvas_tool_schema",
        &args(json!({"canvas": "cp_1", "name": "set_blend"})),
    )
    .unwrap();
    let Call::Tool {
        tool,
        args: shown_args,
    } = shown.call
    else {
        panic!("tool call")
    };
    assert_eq!(
        (tool, shown_args, shown.mutating),
        ("tool_schema", json!({"name": "set_blend"}), false)
    );
    for (door, writes) in [("canvas_call", false), ("canvas_apply", true)] {
        let plan = route(
            door,
            &args(json!({"canvas": "cp_1", "run_id": "run-1", "page": "0:1", "name": "set_blend", "args": {"id": "1:2", "mode": "MULTIPLY"}})),
        )
        .unwrap();
        assert_eq!(plan.mutating, writes, "{door}");
        assert_eq!(plan.page.as_deref(), Some("0:1"), "{door}");
        let Call::Named { tool, args } = plan.call else {
            panic!("named call")
        };
        assert_eq!(tool, "set_blend");
        assert_eq!(
            args,
            json!({"id": "1:2", "mode": "MULTIPLY"}),
            "identity fields never travel in args"
        );
    }
    let bare = route(
        "canvas_call",
        &args(json!({"canvas": "cp_1", "name": "list_pages"})),
    )
    .unwrap();
    let Call::Named {
        args: bare_args, ..
    } = bare.call
    else {
        panic!("named call")
    };
    assert_eq!(bare_args, json!({}), "no args means none");
}

#[test]
fn a_door_refuses_a_name_that_is_not_a_plain_tool_name_and_args_that_are_not_an_object() {
    let long = "a".repeat(65);
    for name in [
        "",
        "Eval",
        "set-blend",
        "../x",
        "1tool",
        "set blend",
        "tool\n",
        long.as_str(),
    ] {
        for door in ["canvas_call", "canvas_apply"] {
            assert!(
                route(door, &args(json!({"canvas": "cp_1", "name": name}))).is_err(),
                "{door} {name:?}"
            );
        }
    }
    for bad in [json!("x"), json!(["a"]), json!(1), Value::Null] {
        assert!(route(
            "canvas_apply",
            &args(json!({"canvas": "cp_1", "name": "set_blend", "args": bad}))
        )
        .is_err());
    }
    assert!(
        route("canvas_apply", &args(json!({"canvas": "cp_1"}))).is_err(),
        "a name is required"
    );
}

#[test]
fn drawing_named_actions_require_their_declared_door_and_explicit_page() {
    let target = |name| args(json!({"canvas":"cp_1", "page":"0:1", "name":name}));
    assert!(route("canvas_call", &target("read_drawing")).is_ok());
    assert!(route("canvas_apply", &target("read_drawing")).is_err());
    for name in ["edit_drawing", "drawing_history", "checkpoint"] {
        assert!(route("canvas_apply", &target(name)).is_ok());
        assert!(route("canvas_call", &target(name)).is_err());
    }
    assert!(route(
        "canvas_call",
        &args(json!({"canvas":"cp_1", "name":"read_drawing"}))
    )
    .is_err());
}
