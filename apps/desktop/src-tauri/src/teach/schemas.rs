//! The input schema and worked examples the teaching tools show an agent.
//!
//! The descriptor is guidance only. `exec_domain::manifests::explanation_validate` stays the
//! authority and still refuses any field it does not know, so nothing here loosens it. The op names
//! and field names mirror its table; a test checks the examples against the real validator.

use serde_json::{json, Value};

const OP_NAMES: [&str; 21] = [
    "line",
    "arrow",
    "trace",
    "polyline",
    "polygon",
    "rect",
    "ellipse",
    "path",
    "text",
    "label",
    "pointer",
    "highlight",
    "ring",
    "erase",
    "clear",
    "square_on_segment",
    "angle_arc",
    "right_angle",
    "brace",
    "underline",
    "dimension",
];

fn point() -> Value {
    json!({ "type": "array", "items": { "type": "number" }, "minItems": 2, "maxItems": 2 })
}

fn with_note(mut schema: Value, note: &str) -> Value {
    schema["description"] = json!(note);
    schema
}

/// One mark. Flat on purpose, like the live voice tool: only `op` is required, and the fields each
/// op takes are named in the notes. Coordinates are 0 to 1.
pub fn op_schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "op": { "type": "string", "enum": OP_NAMES, "description": "The mark. The key is `op`, never `type`." },
            "at": with_note(point(), "[x, y] for text, label, pointer. Not x and y fields."),
            "from": with_note(point(), "[x, y] start: line, arrow, trace, underline, brace, dimension, square_on_segment, angle_arc, right_angle."),
            "to": with_note(point(), "[x, y] end, with from."),
            "vertex": with_note(point(), "[x, y] corner of angle_arc, right_angle."),
            "rect": { "type": "array", "items": { "type": "number" }, "minItems": 4, "maxItems": 4,
                "description": "[x, y, width, height] for rect, ellipse, highlight, ring. Not x, y, w, h fields." },
            "points": { "type": "array", "items": point(), "maxItems": 64, "description": "[x, y] points: polyline, path (2 or more), polygon (3 or more)." },
            "text": { "type": "string", "description": "text (at most 120 characters), label (at most 40)." },
            "label": { "type": "string", "description": "Short name on pointer, square_on_segment, angle_arc, brace, dimension. At most 40 characters." },
            "side": { "type": "string", "enum": ["left", "right"], "description": "square_on_segment." },
            "target": { "type": "string", "description": "erase: the id of an earlier mark to remove." },
            "id": { "type": "string", "description": "Name this mark so erase can remove it." },
            "cue": { "type": "number", "minimum": 0, "maximum": 1, "description": "Where in the spoken sentence the mark starts, 0 to 1." },
            "durMs": { "type": "number", "minimum": 100, "maximum": 4000, "description": "How long it takes to draw." }
        },
        "required": ["op"],
        "additionalProperties": false
    })
}

/// Worked steps the description shows. Each passes the real validator (see the tests).
pub fn example_steps() -> Vec<Value> {
    vec![
        json!({"id":"circle-it","say":"This circle marks the part to look at.","anchor":{"type":"board"},
            "ops":[{"op":"ellipse","rect":[0.3,0.3,0.4,0.3]},{"op":"label","at":[0.5,0.72],"text":"look here"}]}),
        json!({"id":"click-here","say":"Click the highlighted button.","anchor":{"type":"frame","frameId":"FRAME_ID"},
            "ops":[{"op":"ring","rect":[0.82,0.05,0.1,0.06]},{"op":"arrow","from":[0.6,0.2],"to":[0.82,0.08]}]}),
    ]
}

pub fn step_description() -> String {
    let examples: Vec<String> = example_steps().iter().map(Value::to_string).collect();
    format!(
        "Add one step to the lesson being taught by voice: a sentence Exec says, and the marks drawn while it is said. \
         Coordinates are 0 to 1 across the anchor, y downward. Anchor `{{\"type\":\"board\"}}` draws on Exec's Board and is the default: \
         use it whenever the person asks for the board, a drawing or a diagram, even if you read the screen to understand the topic. \
         Anchor `{{\"type\":\"frame\",\"frameId\":\"...\"}}` draws over the screen capture screen_read returned, only when the person asks for marks directly on their screen. \
         Each op is flat: `op` names it and geometry is arrays (`at`, `from`, `to`, `vertex` are [x,y]; `rect` is [x,y,width,height]; `points` is a list of [x,y]), never x/y/w/h or `type` fields. \
         Ops: {}. At most 24 ops per step, 40 steps per lesson. A refused step explains why; fix it and send it again. \
         Valid examples (board, then frame): {}  and  {}",
        OP_NAMES.join(", "),
        examples[0],
        examples[1]
    )
}
