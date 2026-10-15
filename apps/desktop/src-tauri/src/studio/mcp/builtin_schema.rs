//! `canvas_tool_schema` for the tools already in the agent's own tool list (`canvas_open`,
//! `canvas_render_jsx`, ...). The host's schema tool only knows the internal tools behind
//! `canvas_call` and `canvas_apply`, so asking it about a built-in tool always failed.
//!
//! The answer is the public descriptor, the same data the agent already holds, so it needs no
//! project, no authority and no host round trip. Only an exact `canvas_*` name is answered here:
//! an unprefixed name such as `describe` belongs to an internal tool and still goes to the host.
use exec_mcp_protocol::tool::{Effect, ToolOutput};
use serde_json::{json, Map, Value};

use super::schemas;

/// `Some` only for `canvas_tool_schema` asked about one of the built-in tools; `None` sends the call on
/// to the host unchanged.
pub(super) fn answer(tool: &str, arguments: &Map<String, Value>) -> Option<ToolOutput> {
    if tool != "canvas_tool_schema" {
        return None;
    }
    let name = arguments.get("name")?.as_str()?;
    let descriptor = schemas::descriptors()
        .into_iter()
        .find(|descriptor| descriptor.name == name)?;
    Some(ToolOutput::from(json!({
        "name": descriptor.name,
        "category": "Built-in",
        // A built-in tool is called by its own name, not through `canvas_call` or `canvas_apply`.
        "door": descriptor.name,
        "mutates": descriptor.effect != Effect::Read,
        "description": descriptor.description,
        "input": descriptor.input_schema,
    })))
}

#[cfg(test)]
#[path = "builtin_schema_tests.rs"]
mod tests;
