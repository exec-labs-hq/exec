//! Fixed Canvas extensions, shared by the hub, the retained call gate, and native routing.
use serde_json::Value;

pub const DRAWING_ACTIONS: [&str; 4] = [
    "read_drawing",
    "edit_drawing",
    "drawing_history",
    "checkpoint",
];

pub fn is_drawing_action(name: &str) -> bool {
    DRAWING_ACTIONS.contains(&name)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Extension {
    Draft { writes: bool },
    Drawing { writes: bool },
}

impl Extension {
    pub fn writes(self) -> bool {
        match self {
            Self::Draft { writes } | Self::Drawing { writes } => writes,
        }
    }
}

/// This classification only restricts authority. The owning decoder validates the full request.
pub fn extension(name: &str, arguments: &Value) -> Option<Extension> {
    match name {
        "canvas_list" if arguments.get("include_drafts").and_then(Value::as_bool) == Some(true) => {
            Some(Extension::Draft { writes: false })
        }
        "canvas_open" | "video_open"
            if arguments.pointer("/create/draft").and_then(Value::as_bool) == Some(true) =>
        {
            Some(Extension::Draft { writes: true })
        }
        "canvas_call" | "canvas_apply" | "canvas_tool_schema"
            if arguments
                .get("name")
                .and_then(Value::as_str)
                .is_some_and(is_drawing_action) =>
        {
            Some(Extension::Drawing {
                writes: name == "canvas_apply",
            })
        }
        "canvas_tools" if arguments.get("category").and_then(Value::as_str) == Some("Drawing") => {
            Some(Extension::Drawing { writes: false })
        }
        "canvas_screenshot"
            if arguments.get("region").is_some() || arguments.get("ids").is_some() =>
        {
            Some(Extension::Drawing { writes: false })
        }
        _ => None,
    }
}
