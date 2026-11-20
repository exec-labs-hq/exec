//! The one list of Exec Canvas tool names. The provider, the hub's canvas principal gate and the
//! daemon's retained-call gate all read this, so a tool cannot be advertised yet refused downstream.

pub const CANVAS_TOOLS: [&str; 29] = [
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
];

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

        assert_eq!(CANVAS_TOOLS.len(), 29);
        assert!(CANVAS_TOOLS.contains(&"canvas_timeline_read"));
        assert!(CANVAS_TOOLS.contains(&"canvas_timeline_edit"));
        assert!(!CANVAS_TOOLS.contains(&"timeline_verify"));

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
        assert!(!ro_policy.allows_tool(&desc("canvas_timeline_edit", Effect::Write)));
    }
}
