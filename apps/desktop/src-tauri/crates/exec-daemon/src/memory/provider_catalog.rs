//! Memory write descriptor; discovery and retrieval are defined separately.

use exec_mcp_protocol::tool::{Effect, ToolClass, ToolDescriptor};
use serde_json::json;

pub(super) fn catalog() -> Vec<ToolDescriptor> {
    let mut tools = vec![
        ToolDescriptor {
            name: "memory_remember".into(),
            title: Some("Remember Memory".into()),
            description: "Save or change a reusable memory. Existing targets require read_token, expected_revision and expected_content_hash from memory_retrieve. Conflicts require a fresh read; dry_run writes nothing. Outcome contract revision 2.".into(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "title": { "type": "string", "maxLength": 80 },
                    "lines": { "type": "array", "items": { "type": "string" }, "minItems": 1, "maxItems": 12 },
                    "labels": { "type": "array", "items": { "type": "string" }, "maxItems": 4 },
                    "applies_when": { "type": "string", "maxLength": 200 },
                    "refs": { "type": "array", "items": { "type": "string" }, "maxItems": 8 },
                    "scope": { "type": "string", "enum": ["personal", "project", "global"] },
                    "read_token": { "type": "string", "maxLength": 512 },
                    "expected_revision": { "type": "integer", "minimum": 1 },
                    "expected_content_hash": { "type": "string", "maxLength": 64 },
                    "dry_run": { "type": "boolean" },
                    "decision": {
                        "type": "object",
                        "properties": {
                            "action": { "type": "string", "enum": ["skip", "append", "replace", "new", "archive", "restore"] },
                            "target_id": { "type": "string" }
                        },
                        "required": ["action"]
                    }
                },
                "required": ["scope"],
                "anyOf": [
                    { "required": ["title", "lines"] },
                    { "required": ["decision"], "properties": { "decision": {
                        "required": ["action"], "properties": { "action": { "enum": ["archive", "restore", "skip"] } }
                    } } }
                ],
                "additionalProperties": false
            }),
            effect: Effect::Write,
            scope: None,
            // Alias lookup and bounded classifier steps must finish before the caller times out.
            timeout_ms: Some(60_000),
            max_in_flight: Some(4),
            class: ToolClass::Call,
        },
    ];
    tools.extend(super::provider_note_catalog::catalog());
    tools
}
