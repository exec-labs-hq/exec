//! The built-in answer is the public descriptor, bounded, and never captures a host tool name.
use serde_json::{json, Map, Value};

use super::answer;
use crate::studio::mcp::route::TOOLS;
use crate::studio::mcp::schemas;

fn ask(name: &str) -> Option<Value> {
    let args = json!({"name": name});
    answer("canvas_tool_schema", args.as_object().unwrap()).map(|output| output.value)
}

#[test]
fn every_built_in_tool_answers_with_its_own_descriptor() {
    for descriptor in schemas::descriptors() {
        let value = ask(&descriptor.name).unwrap_or_else(|| panic!("{}", descriptor.name));
        assert_eq!(value["name"], descriptor.name);
        assert_eq!(value["door"], descriptor.name);
        assert_eq!(value["input"], descriptor.input_schema);
        assert_eq!(
            value["mutates"],
            descriptor.effect != exec_mcp_protocol::tool::Effect::Read
        );
    }
    // The answered set is exactly the advertised set, so the two cannot drift.
    assert_eq!(schemas::descriptors().len(), TOOLS.len());
}

#[test]
fn the_session_failures_now_get_their_real_arguments() {
    // `create` is an object, which the agent had to learn by trial and error.
    let open = ask("canvas_open").unwrap();
    let text = open["input"].to_string();
    assert!(
        text.contains("\"create\"") && text.contains("\"title\""),
        "{text}"
    );
    assert_eq!(ask("canvas_render_jsx").unwrap()["mutates"], true);
    assert_eq!(ask("canvas_read").unwrap()["mutates"], false);
}

#[test]
fn only_an_exact_built_in_name_is_answered() {
    // Unprefixed and unknown names belong to the host (`describe` is an internal tool, not `canvas_describe`).
    for name in [
        "describe",
        "render_jsx",
        "render",
        "canvas_nope",
        "CANVAS_OPEN",
        "",
        "canvas_",
    ] {
        assert!(ask(name).is_none(), "{name}");
    }
}

#[test]
fn other_tools_and_malformed_arguments_pass_through() {
    let args = json!({"name": "canvas_open"});
    assert!(answer("canvas_tools", args.as_object().unwrap()).is_none());
    assert!(answer("canvas_call", args.as_object().unwrap()).is_none());
    assert!(answer("canvas_tool_schema", &Map::new()).is_none());
    for bad in [
        json!({"name": 7}),
        json!({"name": null}),
        json!({"name": ["canvas_open"]}),
    ] {
        assert!(answer("canvas_tool_schema", bad.as_object().unwrap()).is_none());
    }
}

#[test]
fn an_answer_stays_small_enough_to_read() {
    for descriptor in schemas::descriptors() {
        let size = ask(&descriptor.name).unwrap().to_string().len();
        assert!(size < 16 * 1024, "{} is {size} bytes", descriptor.name);
    }
}
