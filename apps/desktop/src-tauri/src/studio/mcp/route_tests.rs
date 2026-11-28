//! Owning pure tests for routing and the catalog. No app, host or network. New behavior: no historical RED claimed.
use serde_json::{json, Map, Value};

use super::{
    combine_variables, declared_keys, kind, route, Call, Kind, Output, HOST_ID_MAX, TOOLS,
};
use crate::studio::mcp::schemas::descriptors;

fn args(value: Value) -> Map<String, Value> {
    value.as_object().expect("object").clone()
}

#[test]
fn the_catalog_is_exactly_the_contracted_tools() {
    let tools = descriptors();
    assert_eq!(
        tools.len(),
        44,
        "the original tools and doors, plus the dedicated video tools"
    );
    let names: Vec<_> = tools.iter().map(|tool| tool.name.as_str()).collect();
    assert_eq!(
        names, TOOLS,
        "catalog order and routing table share one list"
    );
    for tool in &tools {
        tool.validate().unwrap();
        let expected_timeout = match tool.name.as_str() {
            "video_media_probe"
            | "video_timeline_read"
            | "video_timeline_edit"
            | "video_timeline_verify"
            | "video_generate_audio"
            | "video_generate"
            | "video_media_transcribe"
            | "video_motion_write"
            | "video_motion_blocks"
            | "video_render_start"
            | "video_render_cancel" => Some(15_000),
            "video_media_frame" => Some(20_000),
            "video_motion_check" | "video_timeline_look" | "video_project_package" => Some(60_000),
            _ => Some(30_000),
        };
        assert_eq!(
            tool.timeout_ms, expected_timeout,
            "unexpected timeout for {}",
            tool.name
        );
        let expected_in_flight = if matches!(
            tool.name.as_str(),
            "video_motion_check"
                | "video_timeline_look"
                | "video_render_start"
                | "video_project_package"
        ) {
            Some(1)
        } else {
            Some(8)
        };
        assert_eq!(tool.max_in_flight, expected_in_flight);
        assert!(
            tool.scope.is_none(),
            "a catalog can never grant itself reach"
        );
        assert!(kind(&tool.name).is_some());
    }
    assert!(matches!(kind("video_media_probe"), Some(Kind::Video)));
    assert!(matches!(kind("video_media_frame"), Some(Kind::Video)));
    assert_eq!(
        kind("browser_read").map(|_| ()),
        None,
        "ordinary tools are not ours"
    );
}

#[test]
fn every_mutating_tool_accepts_run_id_and_no_read_tool_claims_a_run() {
    for tool in descriptors() {
        let keys = declared_keys(&tool.input_schema);
        // canvas_open and canvas_models are catalog-write/read tools that never claim a run (contracts 3).
        let writes = !matches!(
            tool.name.as_str(),
            "canvas_list" | "canvas_open" | "canvas_models" | "video_open" | "video_models"
        ) && tool.effect != exec_mcp_protocol::tool::Effect::Read;
        assert_eq!(keys.contains(&"run_id".to_owned()), writes, "{}", tool.name);
    }
}

#[test]
fn generation_tools_route_to_the_shared_generation_runner() {
    for tool in [
        "canvas_models",
        "canvas_generate_image",
        "video_generate_audio",
        "video_generate",
        "canvas_generation_status",
        "video_models",
        "video_generation_status",
    ] {
        assert!(matches!(kind(tool), Some(Kind::Generation)), "{tool}");
    }
}

#[test]
fn identity_fields_never_reach_the_host_and_page_becomes_page_id() {
    let plan = route(
        "canvas_read",
        &args(json!({
            "canvas": "cp_1", "run_id": "attacker", "page": "0:1", "depth": 2,
        })),
    )
    .unwrap();
    let Call::Tool { tool, args } = plan.call else {
        panic!("tool call")
    };
    assert_eq!(tool, "read_canvas_tree");
    assert_eq!(args, json!({"depth": 2}));
    assert_eq!(plan.page.as_deref(), Some("0:1"));
    assert!(!plan.mutating);
}

#[test]
fn screenshot_and_export_use_host_operations_with_exact_caps() {
    let shot = route(
        "canvas_screenshot",
        &args(json!({"canvas": "c", "id": "1:2", "page": "0:1"})),
    )
    .unwrap();
    assert_eq!(shot.output, Output::Image);
    let Call::Op {
        op,
        args: shot_args,
    } = shot.call
    else {
        panic!("op")
    };
    assert_eq!(
        (op, shot_args),
        (
            "screenshot",
            json!({"nodeId": "1:2", "pageId": "0:1", "maxSide": 1024})
        )
    );
    let page_shot = route(
        "canvas_screenshot",
        &args(json!({"canvas": "c", "page": "0:1"})),
    )
    .unwrap();
    let Call::Op {
        args: page_args, ..
    } = page_shot.call
    else {
        panic!("op")
    };
    assert_eq!(page_args, json!({"pageId": "0:1", "maxSide": 2048}));
    let code = route(
        "canvas_export_code",
        &args(json!({"canvas": "c", "id": "1:2", "format": "jsx"})),
    )
    .unwrap();
    assert_eq!(code.output, Output::Code);
}

#[test]
fn layout_is_one_batch_of_only_the_nonempty_copied_calls() {
    let plan = route(
        "canvas_set_layout",
        &args(json!({
            "canvas": "c", "id": "1:2", "layout": {"direction": "HORIZONTAL"}, "child": {},
        })),
    )
    .unwrap();
    let Call::Batch(calls) = plan.call else {
        panic!("batch")
    };
    assert_eq!(
        calls,
        vec![(
            "set_layout",
            json!({"direction": "HORIZONTAL", "id": "1:2"})
        )]
    );
    assert!(route(
        "canvas_set_layout",
        &args(json!({"canvas":"c","id":"1:2","layout":{},"child":{}}))
    )
    .is_err());
}

#[test]
fn variable_lists_route_as_reads_whatever_the_catalog_annotation() {
    let plan = route(
        "canvas_variables",
        &args(json!({"canvas": "c", "action": "list"})),
    )
    .unwrap();
    assert!(!plan.mutating);
    assert_eq!(plan.output, Output::Variables);
    let plan = route(
        "canvas_variables",
        &args(json!({"canvas":"c","action":"unbind","node_id":"1:2","field":"text"})),
    )
    .unwrap();
    assert!(plan.mutating);
}

#[test]
fn non_string_or_oversized_identity_values_are_refused_before_dispatch() {
    for bad in [
        json!({"canvas":"c","page":7}),
        json!({"canvas":"c","page":""}),
        json!({"canvas":"c","page":"x".repeat(HOST_ID_MAX + 1)}),
    ] {
        assert!(route("canvas_read", &args(bad)).is_err());
    }
    assert!(route(
        "canvas_read",
        &args(json!({"canvas":"c","page":"x".repeat(HOST_ID_MAX)}))
    )
    .is_ok());
}

#[test]
fn get_jsx_never_forwards_path_and_render_never_accepts_insert_index() {
    let catalog = descriptors();
    let keys = |name: &str| {
        declared_keys(
            &catalog
                .iter()
                .find(|tool| tool.name == name)
                .unwrap()
                .input_schema,
        )
    };
    assert!(!keys("canvas_get_jsx").contains(&"path".to_owned()));
    assert!(!keys("canvas_render_jsx").contains(&"insert_index".to_owned()));
    let jsx = route("canvas_get_jsx", &args(json!({"canvas": "c", "id": "1:2"}))).unwrap();
    let Call::Tool {
        tool,
        args: jsx_args,
    } = jsx.call
    else {
        panic!("tool")
    };
    assert_eq!((tool, jsx_args), ("get_jsx", json!({"id": "1:2"})));
    let render = route("canvas_render_jsx", &args(json!({
        "canvas": "c", "run_id": "r", "jsx": "<Frame/>", "parent_id": "0:1", "replace_id": "1:2", "x": 4, "y": 5,
    }))).unwrap();
    let Call::Tool {
        tool,
        args: render_args,
    } = render.call
    else {
        panic!("tool")
    };
    assert_eq!(tool, "render");
    assert_eq!(
        render_args,
        json!({"jsx": "<Frame/>", "parent_id": "0:1", "replace_id": "1:2", "x": 4, "y": 5})
    );
}

#[test]
fn variable_lists_combine_the_two_copied_result_shapes_exactly() {
    let combined = combine_variables(&[
        json!({"count": 1, "variables": [{"id": "v1"}]}),
        json!({"count": 1, "collections": [{"id": "c1"}]}),
    ])
    .unwrap();
    assert_eq!(
        combined,
        json!({"count": 1, "variables": [{"id": "v1"}], "collections": [{"id": "c1"}]})
    );
    assert!(combine_variables(&[json!({"count": 0})]).is_err());
    assert!(combine_variables(&[json!({"error": "x"}), json!({"collections": []})]).is_err());
}

#[path = "route_validation_tests.rs"]
mod validation;
