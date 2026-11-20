//! The one list of Exec Canvas tool names. The provider, the hub's canvas principal gate and the
//! daemon's retained-call gate all read this, so a tool cannot be advertised yet refused downstream.

pub const CANVAS_TOOLS: [&str; 26] = [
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
}
