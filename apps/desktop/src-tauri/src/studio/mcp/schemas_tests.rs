use serde_json::json;

use super::descriptors;

#[test]
fn canvas_open_exposes_nested_argument_types_at_the_schema_root() {
    let schema = descriptors()
        .into_iter()
        .find(|tool| tool.name == "canvas_open")
        .unwrap()
        .input_schema;
    // Muse serialized `create` as text when its type appeared only inside oneOf.
    assert_eq!(schema["properties"]["canvas"]["type"], json!("string"));
    let create = &schema["properties"]["create"];
    assert_eq!(create["type"], json!("object"));
    assert_eq!(create["properties"]["title"]["type"], json!("string"));
    assert_eq!(create["properties"]["worktree"]["type"], json!("string"));
    assert_eq!(create["required"], json!(["title"]));
    assert_eq!(create["additionalProperties"], json!(false));
    assert_eq!(schema["additionalProperties"], json!(false));
    assert_eq!(schema["required"], json!([]));
    // Both/neither still fail; exposing the types must not loosen the contract.
    assert_eq!(
        schema["oneOf"],
        json!([{"required":["canvas"]},{"required":["create"]}])
    );
}

#[test]
fn layout_catalog_accepts_either_layout_or_child_fields() {
    let descriptor = descriptors()
        .into_iter()
        .find(|tool| tool.name == "canvas_set_layout")
        .unwrap();
    let schema = descriptor.input_schema;
    let required = schema["required"].as_array().unwrap();
    for request in [
        json!({"canvas":"cp_one","id":"1:2","layout":{"direction":"HORIZONTAL"}}),
        json!({"canvas":"cp_one","id":"1:2","child":{"grow":1}}),
    ] {
        assert!(
            required
                .iter()
                .all(|field| request.get(field.as_str().unwrap()).is_some()),
            "a valid layout variant must satisfy the catalog's required fields: {request}"
        );
    }
    assert_eq!(schema["additionalProperties"], json!(false));
    assert_eq!(schema["properties"]["layout"]["type"], json!("object"));
    assert_eq!(schema["properties"]["child"]["type"], json!("object"));
    assert_eq!(
        schema["anyOf"],
        json!([
            {"properties":{"layout":{"minProperties":1}},"required":["layout"]},
            {"properties":{"child":{"minProperties":1}},"required":["child"]}
        ])
    );
}

#[test]
fn generate_image_declares_exact_placement_as_a_strict_point() {
    let descriptor = descriptors()
        .into_iter()
        .find(|tool| tool.name == "canvas_generate_image")
        .unwrap();
    let at = &descriptor.input_schema["properties"]["at"];
    assert_eq!(at["type"], json!("object"));
    assert_eq!(at["required"], json!(["x", "y"]));
    assert_eq!(at["additionalProperties"], json!(false));
    assert_eq!(at["properties"]["x"]["type"], json!("number"));
    assert_eq!(at["properties"]["y"]["type"], json!("number"));
}

#[test]
fn static_discovery_tools_do_not_require_a_canvas_id() {
    let tools = descriptors()
        .into_iter()
        .find(|tool| tool.name == "canvas_tools")
        .unwrap();
    assert_eq!(tools.input_schema["required"], json!([]));
    let schema = descriptors()
        .into_iter()
        .find(|tool| tool.name == "canvas_tool_schema")
        .unwrap();
    assert_eq!(schema.input_schema["required"], json!(["name"]));
}

#[test]
fn video_media_descriptors_are_strict_and_within_24_kb_budget() {
    let video: Vec<_> = descriptors()
        .into_iter()
        .filter(|tool| {
            matches!(
                tool.name.as_str(),
                "video_media_probe"
                    | "video_media_frame"
                    | "video_media_import"
                    | "video_timeline_read"
                    | "video_timeline_edit"
                    | "video_generate_audio"
                    | "video_media_transcribe"
                    | "video_motion_write"
                    | "video_motion_blocks"
                    | "video_motion_check"
                    | "video_timeline_look"
                    | "video_render_start"
                    | "video_render_status"
                    | "video_render_cancel"
            )
        })
        .collect();
    assert_eq!(video.len(), 14);
    let encoded = serde_json::to_vec(&video).unwrap();
    assert!(
        encoded.len() <= 24 * 1024,
        "video descriptors exceeded 24 KB budget: {} bytes",
        encoded.len()
    );
    for tool in &video {
        assert_eq!(tool.input_schema["additionalProperties"], json!(false));
    }
}
