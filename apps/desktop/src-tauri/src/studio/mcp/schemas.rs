#[path = "schema_fields.rs"]
mod schema_fields;
#[path = "schema_paints.rs"]
mod schema_paints;
#[path = "schema_structure.rs"]
mod schema_structure;
#[path = "schema_variables.rs"]
mod schema_variables;
#[path = "schema_video.rs"]
mod schema_video;
use exec_mcp_protocol::tool::{Effect, ToolClass, ToolDescriptor};
use schema_fields::{array, choices, id, ids, integer, name, number, object, string};
use serde_json::{json, Value};

pub(super) fn descriptors() -> Vec<ToolDescriptor> {
    let mut list = vec![
        entry(
            "canvas_list",
            "List canvases in your authorized repository worktrees.",
            object(json!({"include_drafts":{"type":"boolean"},"limit":integer(1,50),"cursor":id()}), &[]),
            Effect::Read,
        ),
        entry(
            "canvas_open",
            "Open a canvas, or create one in an authorized worktree.",
            open_schema(),
            Effect::Write,
        ),
        entry(
            "video_open",
            "Open a video project in the video editor, create one, or import a .exec-motion folder in an authorized worktree.",
            schema_video::video_open_schema(),
            Effect::Write,
        ),
        canvas(
            "canvas_read",
            "Read a bounded page tree with node IDs, names and dimensions.",
            json!({"page":id(),"root":id(),"depth":integer(1,6),"limit":integer(1,400)}),
            &[],
            Effect::Read,
        ),
        canvas(
            "canvas_describe",
            "Describe selected nodes or a page using the design engine.",
            json!({"ids":ids(1),"page":id()}),
            &[],
            Effect::Read,
        ),
        canvas(
            "canvas_selection",
            "Read what the person has selected on the canvas: layer ids, names and types. Call it first whenever the person says this, that, here, selected or highlighted without naming a layer, then pass the ids as the target.",
            json!({}),
            &[],
            Effect::Read,
        ),
        canvas(
            "canvas_get_jsx",
            "Read design JSX for a node and its children.",
            json!({"id":id()}),
            &["id"],
            Effect::Read,
        ),
        canvas(
            "canvas_screenshot",
            "Render a canvas page or node as a bounded PNG image. Managed sessions can select multiple IDs or crop to a region and must specify the page.",
            json!({"id":id(),"ids":ids(1),"region":screenshot_region(),"page":id(),"max_side":integer(1,2048)}),
            &[],
            Effect::Read,
        ),
        canvas(
            "canvas_render_jsx",
            "Render design JSX into editable canvas nodes.",
            json!({"jsx":string(1024*1024,true),"parent_id":id(),"replace_id":id(),
                "x":number(None,None),"y":number(None,None)}),
            &["jsx"],
            Effect::Write,
        ),
        canvas(
            "canvas_create_frame",
            "Create a named frame with a preset or explicit dimensions.",
            json!({"name":name(),"preset":choices(&["desktop-1440","laptop-1280","tablet-834","iphone-393","android-412"]),
                "width":number(Some(1.0),None),"height":number(Some(1.0),None),
                "x":number(None,None),"y":number(None,None)}),
            &["name"],
            Effect::Write,
        ),
        canvas(
            "canvas_update",
            "Apply ordered node property changes as one canvas action.",
            json!({"updates":array(object(json!({"id":id(),"props":schema_fields::node_props()}), &["id","props"]),1,Some(100))}),
            &["updates"],
            Effect::Write,
        ),
        canvas(
            "canvas_set_layout",
            "Set auto layout and optional child sizing on a node.",
            json!({"id":id(),"layout":schema_fields::layout(),"child":schema_fields::child_layout()}),
            &["id"],
            Effect::Write,
        ),
        canvas(
            "canvas_set_text",
            "Set text and optional font, spacing, alignment and color.",
            json!({"id":id(),"text":string(1024*1024,false),"style":schema_fields::text_style()}),
            &["id"],
            Effect::Write,
        ),
        canvas(
            "canvas_set_fill",
            "Replace specified paint arrays, radius or opacity; omitted fields are preserved.",
            {
                let mut fields = schema_paints::fields();
                fields["id"] = id();
                fields
            },
            &["id"],
            Effect::Write,
        ),
        entry(
            "canvas_structure",
            "Group, ungroup, reparent, clone, delete, rename or move canvas nodes.",
            schema_structure::schema(),
            Effect::Write,
        ),
        canvas(
            "canvas_query",
            "Find nodes by XPath, name or node type in the current page.",
            json!({"xpath":string(4096,true),"name":name(),"type":schema_fields::node_type(),"limit":integer(1,200)}),
            &[],
            Effect::Read,
        ),
        entry(
            "canvas_variables",
            "List, create, set, bind or unbind design variables.",
            schema_variables::schema(),
            Effect::Write,
        ),
        canvas(
            "canvas_export_code",
            "Export node code as design JSX or Tailwind text.",
            json!({"id":id(),"format":choices(&["jsx","tailwind"])}),
            &["id", "format"],
            Effect::Read,
        ),
        entry(
            "canvas_models",
            "List media models and current settings for an explicitly authorized canvas.",
            object(
                json!({"kind":choices(&["image","music","voice","sfx","transcribe"]),"canvas":id()}),
                &[],
            ),
            Effect::Read,
        ),
        canvas(
            "canvas_generate_image",
            "Begin image generation and return its placeholders immediately.",
            json!({"prompt":string(4000,true),"count":integer(1,4),"model":name(),
                "params":object(json!({"resolution":name(),"aspect_ratio":name(),"quality":name(),"seed":{"type":"integer"}}), &[]),
                "refs":array(id(),0,Some(4)),"mode":choices(&["create","edit"]),
                "target":id(),"near":id(),"group":id(),
                "at":object(json!({"x":number(None,None),"y":number(None,None)}), &["x","y"])}),
            &["prompt"],
            Effect::External,
        ),
        canvas(
            "canvas_generation_status",
            "Read generation progress; optionally wait up to 25 seconds.",
            json!({"generation":id(),"wait_s":number(Some(0.0),Some(25.0))}),
            &["generation"],
            Effect::Read,
        ),
        entry(
            "video_models",
            "List media models and current settings for a video project.",
            object(
                json!({"kind":choices(&["image","music","voice","sfx","transcribe"]),"canvas":id()}),
                &[],
            ),
            Effect::Read,
        ),
        canvas(
            "video_generation_status",
            "Read generation progress and completed project assets. Optionally wait up to 25 seconds.",
            json!({"generation":id(),"wait_s":number(Some(0.0),Some(25.0))}),
            &["generation"],
            Effect::Read,
        ),
        entry(
            "canvas_tools",
            "List more canvas tools by category, or the tools in one category.",
            object(json!({"canvas":id(),"category":name()}), &[]),
            Effect::Read,
        ),
        entry(
            "canvas_tool_schema",
            "Show the exact arguments of one listed canvas tool.",
            object(json!({"canvas":id(),"name":name()}), &["name"]),
            Effect::Read,
        ),
        canvas(
            "canvas_call",
            "Run a listed canvas tool that only reads.",
            json!({"name":name(),"args":{"type":"object"},"page":id()}),
            &["name"],
            Effect::Read,
        ),
        canvas(
            "canvas_apply",
            "Run a listed canvas tool that changes the canvas.",
            json!({"name":name(),"args":{"type":"object"},"page":id()}),
            &["name"],
            Effect::Write,
        ),
    ];
    list.extend(schema_video::descriptors());
    list
}

fn screenshot_region() -> Value {
    object(
        json!({
            "x":number(Some(-1_000_000.0),Some(1_000_000.0)),
            "y":number(Some(-1_000_000.0),Some(1_000_000.0)),
            "width":number(Some(0.001),Some(2_000_000.0)),
            "height":number(Some(0.001),Some(2_000_000.0)),
        }),
        &["x", "y", "width", "height"],
    )
}

fn open_schema() -> Value {
    // Keep argument types at the root for clients that only inspect properties.
    let mut schema = object(
        json!({"canvas":id(),
            "create":object(json!({"title":name(),"worktree":string(4096,true),"draft":{"type":"boolean"}}), &["title"])}),
        &[],
    );
    schema["oneOf"] = json!([{"required":["canvas"]},{"required":["create"]}]);
    schema
}

fn canvas(
    tool: &str,
    description: &str,
    mut fields: Value,
    required: &[&str],
    effect: Effect,
) -> ToolDescriptor {
    fields["canvas"] = id();
    if effect != Effect::Read {
        fields["run_id"] = id();
    }
    let mut required = required.to_vec();
    required.push("canvas");
    let mut schema = object(fields, &required);
    match tool {
        "canvas_create_frame" => {
            schema["anyOf"] = json!([{"required":["preset"]},{"required":["width","height"]}])
        }
        "canvas_set_text" => {
            schema["anyOf"] = json!([{"required":["text"]},{"required":["style"]}])
        }
        "canvas_set_fill" => {
            schema["anyOf"] = json!([{"required":["fills"]},{"required":["strokes"]},
            {"required":["effects"]},{"required":["radius"]},{"required":["opacity"]}])
        }
        "canvas_set_layout" => {
            schema["anyOf"] = json!([
            {"properties":{"layout":{"minProperties":1}},"required":["layout"]},
            {"properties":{"child":{"minProperties":1}},"required":["child"]}])
        }
        _ => {}
    }
    entry(tool, description, schema, effect)
}
fn entry(name: &str, description: &str, input_schema: Value, effect: Effect) -> ToolDescriptor {
    ToolDescriptor {
        name: name.to_owned(),
        description: description.to_owned(),
        input_schema,
        effect,
        title: None,
        scope: None,
        timeout_ms: Some(30_000),
        max_in_flight: Some(8),
        class: if matches!(name, "canvas_generation_status" | "video_generation_status") {
            ToolClass::Parked
        } else {
            ToolClass::Call
        },
    }
}

#[cfg(test)]
#[path = "schemas_tests.rs"]
mod tests;
