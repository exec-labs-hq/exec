//! Initialize guidance is selected from the admitted principal.
use crate::{Hub, Principal};
use exec_mcp_protocol::{version, SERVER_NAME};
use serde_json::{json, Value};

pub(crate) fn initialize_result(hub: &Hub, params: &Value, principal: &Principal) -> Value {
    let requested = params.get("protocolVersion").and_then(Value::as_str);
    let mut result = json!({
        "protocolVersion": version::negotiate(requested),
        "capabilities": { "tools": { "listChanged": true } },
        "serverInfo": { "name": SERVER_NAME, "version": env!("CARGO_PKG_VERSION") },
    });
    let instructions = match principal {
        Principal::Canvas(_) => vec![CANVAS_INSTRUCTIONS.to_owned()],
        _ => hub.registry.instructions(),
    };
    if !instructions.is_empty() {
        result["instructions"] = json!(instructions.join("\n\n"));
    }
    result
}

// Exact canonical section 3 instructions; ordinary provider guidance is unchanged.
const CANVAS_INSTRUCTIONS: &str = r#"canvas_* tools edit Exec Canvas, a design canvas shown to the person beside the chat. Files live in canvases/<slug>/.
Call canvas_list or canvas_open first and pass the canvas id to every other tool.
Design with canvas_render_jsx (design JSX: <Frame>, <Text>, <Rect>, auto layout props), then canvas_screenshot to check, then fix with canvas_update, canvas_set_layout, canvas_set_text, canvas_set_fill.
Generate images with canvas_generate_image; it returns placeholders at once. Wait with canvas_generation_status, never by polling other tools.
With nothing selected, omit target; images are placed in a new group in view. Pass target to fill a frame or shape.
If a call returns busy, another run holds that part of the canvas; work elsewhere or wait."#;
