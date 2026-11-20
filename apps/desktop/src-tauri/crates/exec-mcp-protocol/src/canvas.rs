//! The one list of Exec Canvas tool names. The provider, the hub's canvas principal gate and the
//! daemon's retained-call gate all read this, so a tool cannot be advertised yet refused downstream.

use serde_json::{Map, Value};

pub const CANVAS_TOOLS: [&str; 37] = [
    "canvas_list",
    "canvas_open",
    "canvas_read",
    "canvas_describe",
    "canvas_selection",
    "canvas_get_jsx",
    "canvas_screenshot",
    "canvas_render_jsx",
    "canvas_create_frame",
    "canvas_update",
    "canvas_set_layout",
    "canvas_set_text",
    "canvas_set_fill",
    "canvas_structure",
    "canvas_query",
    "canvas_variables",
    "canvas_export_code",
    "canvas_models",
    "canvas_generate_image",
    "canvas_generation_status",
    "canvas_tools",
    "canvas_tool_schema",
    "canvas_call",
    "canvas_apply",
    "canvas_media_probe",
    "canvas_media_frame",
    "canvas_timeline_read",
    "canvas_timeline_edit",
    "canvas_generate_audio",
    "canvas_media_transcribe",
    "canvas_motion_write",
    "canvas_motion_blocks",
    "canvas_motion_check",
    "canvas_timeline_look",
    "canvas_render_start",
    "canvas_render_status",
    "canvas_render_cancel",
];

#[derive(Default)]
pub struct ListArgs<'a> {
    pub include_drafts: bool,
    pub cursor: Option<&'a str>,
    pub limit: Option<usize>,
}

impl<'a> ListArgs<'a> {
    /// Validate the same argument object in the native provider and the retained-call gate.
    pub fn parse(arguments: &'a Map<String, Value>) -> Option<Self> {
        let mut args = Self::default();
        for (key, value) in arguments {
            match (key.as_str(), value) {
                ("include_drafts", Value::Bool(include_drafts)) => {
                    args.include_drafts = *include_drafts;
                }
                ("cursor", Value::String(cursor)) if project_id(cursor) => {
                    args.cursor = Some(cursor);
                }
                ("limit", Value::Number(limit)) => {
                    args.limit = Some(limit.as_u64().filter(|n| (1..=50).contains(n))? as usize);
                }
                _ => return None,
            }
        }
        if !args.include_drafts && (args.cursor.is_some() || args.limit.is_some()) {
            return None;
        }
        Some(args)
    }
}

pub fn project_id(value: &str) -> bool {
    value.len() <= 128
        && value.strip_prefix("cp_").is_some_and(|tail| {
            !tail.is_empty()
                && tail.bytes().all(|byte| {
                    byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte) || byte == b'-'
                })
        })
}

#[cfg(test)]
mod tests {
    use super::CANVAS_TOOLS;

    #[test]
    fn names_are_unique_and_canvas_prefixed() {
        let mut seen = std::collections::BTreeSet::new();
        for name in CANVAS_TOOLS {
            assert!(name.starts_with("canvas_"), "{name}");
            assert!(seen.insert(name), "duplicate {name}");
        }
    }

    #[test]
    fn the_four_discovery_doors_are_listed() {
        for door in [
            "canvas_tools",
            "canvas_tool_schema",
            "canvas_call",
            "canvas_apply",
        ] {
            assert!(CANVAS_TOOLS.contains(&door), "{door}");
        }
    }

    #[test]
    fn timeline_tools_are_listed_and_door_tool_stays_out_and_read_only_policy_enforced() {
        use crate::external::ExternalPolicy;
        use crate::tool::{Effect, ToolClass, ToolDescriptor};

        assert_eq!(CANVAS_TOOLS.len(), 37);
        assert!(CANVAS_TOOLS.contains(&"canvas_timeline_read"));
        assert!(CANVAS_TOOLS.contains(&"canvas_timeline_edit"));
        assert!(CANVAS_TOOLS.contains(&"canvas_motion_write"));
        assert!(CANVAS_TOOLS.contains(&"canvas_motion_blocks"));
        assert!(CANVAS_TOOLS.contains(&"canvas_motion_check"));
        assert!(CANVAS_TOOLS.contains(&"canvas_timeline_look"));
        assert!(CANVAS_TOOLS.contains(&"canvas_render_start"));
        assert!(CANVAS_TOOLS.contains(&"canvas_render_status"));
        assert!(CANVAS_TOOLS.contains(&"canvas_render_cancel"));
        assert!(!CANVAS_TOOLS.contains(&"timeline_verify"));
        assert!(!CANVAS_TOOLS.contains(&"motion_params"));

        let ro_policy = ExternalPolicy {
            toolsets: vec!["canvas".into()],
            allow_write: false,
            allow_external: false,
            personal_memory: false,
        };
        let desc = |name: &str, effect: Effect| ToolDescriptor {
            name: name.into(),
            title: None,
            description: "Test".into(),
            input_schema: serde_json::json!({"type": "object"}),
            effect,
            scope: None,
            timeout_ms: Some(15_000),
            max_in_flight: Some(8),
            class: ToolClass::Call,
        };
        assert!(ro_policy.allows_tool(&desc("canvas_timeline_read", Effect::Read)));
        assert!(ro_policy.allows_tool(&desc("canvas_motion_blocks", Effect::Read)));
        assert!(ro_policy.allows_tool(&desc("canvas_motion_check", Effect::Read)));
        assert!(!ro_policy.allows_tool(&desc("canvas_timeline_edit", Effect::Write)));
        assert!(!ro_policy.allows_tool(&desc("canvas_motion_write", Effect::Write)));
    }
}
