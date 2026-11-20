//! `SL17` agent-surface audit: capability map, catalog table conformance, descriptor budget, skill completeness
//! and the recipe rubric (the scripted evals of `09-skill.md` section 5, run on the recipe text, free and fast).
use exec_domain::orchestration::skills::{skill_body, skill_files};
use exec_mcp_protocol::canvas::CANVAS_TOOLS;
use exec_mcp_protocol::external::VIDEO_TOOLS;
use exec_mcp_protocol::tool::Effect;

use super::activity::activity_label;
use super::provider::strict_top_level;
use super::route::{kind, Kind};
use super::schemas::descriptors;

/// (tool, effect, deadline ms, route) straight from the catalog table in `08-mcp-tools.md` section 2.
const CATALOG: &[(&str, Effect, u64, &str)] = &[
    (
        "canvas_generate_audio",
        Effect::External,
        15_000,
        "generation",
    ),
    (
        "canvas_generation_status",
        Effect::Read,
        30_000,
        "generation",
    ),
    // Shipped by PR #29 at the 30 s builtin default and pinned by route_tests; kept, not narrowed.
    ("canvas_models", Effect::Read, 30_000, "generation"),
    ("canvas_timeline_read", Effect::Read, 15_000, "host"),
    ("canvas_timeline_edit", Effect::Write, 15_000, "host"),
    ("canvas_motion_write", Effect::Write, 15_000, "host"),
    ("canvas_motion_blocks", Effect::Read, 15_000, "host"),
    ("canvas_motion_check", Effect::Read, 60_000, "video"),
    ("canvas_timeline_look", Effect::Read, 60_000, "video"),
    ("canvas_render_start", Effect::External, 15_000, "video"),
    ("canvas_render_status", Effect::Read, 30_000, "video"),
    ("canvas_render_cancel", Effect::Write, 15_000, "video"),
    ("canvas_media_probe", Effect::Read, 15_000, "video"),
    ("canvas_media_transcribe", Effect::External, 15_000, "video"),
    ("canvas_media_frame", Effect::Write, 20_000, "video"),
];

fn route_name(tool: &str) -> &'static str {
    match kind(tool).expect("routed") {
        Kind::Native => "native",
        Kind::Generation => "generation",
        Kind::Video => "video",
        Kind::Host => "host",
    }
}

#[test]
fn catalog_table_matches_descriptors_routes_and_the_external_video_toolset() {
    assert_eq!(CANVAS_TOOLS.len(), 37);
    assert_eq!(VIDEO_TOOLS.len(), CATALOG.len());
    let all = descriptors();
    for (name, effect, deadline, route) in CATALOG {
        let descriptor = all
            .iter()
            .find(|d| d.name == *name)
            .unwrap_or_else(|| panic!("{name}"));
        assert_eq!(descriptor.effect, *effect, "{name} effect");
        assert_eq!(descriptor.timeout_ms, Some(*deadline), "{name} deadline");
        assert_eq!(route_name(name), *route, "{name} route");
        assert!(VIDEO_TOOLS.contains(name), "{name} in the video toolset");
        assert!(CANVAS_TOOLS.contains(name), "{name} in CANVAS_TOOLS");
        assert_eq!(
            descriptor.input_schema["additionalProperties"], false,
            "{name} strict"
        );
        assert!(
            descriptor.description.len() <= 400,
            "{name} description is short"
        );
        assert!(
            strict_top_level(name, serde_json::json!({"bogus_field": 1})).is_err(),
            "{name}"
        );
        let label = activity_label(name);
        let generation = name.starts_with("canvas_models") || name == &"canvas_generation_status";
        assert!(
            label.is_some() || generation,
            "{name} needs an Activity label"
        );
    }
}

#[test]
fn video_descriptors_stay_inside_the_24_kb_budget() {
    let all = descriptors();
    let bytes: usize = CATALOG
        .iter()
        .map(|(name, ..)| {
            let d = all.iter().find(|d| d.name == *name).unwrap();
            serde_json::to_vec(d).unwrap().len()
        })
        .sum();
    assert!(bytes <= 24 * 1024, "video descriptors are {bytes} bytes");
}

#[test]
fn every_capability_in_the_feature_spec_maps_to_a_tool_or_door_call() {
    let capabilities: &[(&str, &str)] = &[
        ("read the timeline", "canvas_timeline_read"),
        ("edit the timeline", "canvas_timeline_edit"),
        ("verify the timeline", "timeline_verify"),
        ("write motion graphics", "canvas_motion_write"),
        ("browse motion blocks", "canvas_motion_blocks"),
        ("check a motion clip", "canvas_motion_check"),
        ("adjust motion params", "motion_params"),
        ("look at timeline frames", "canvas_timeline_look"),
        ("probe imported media", "canvas_media_probe"),
        ("extract a still", "canvas_media_frame"),
        ("transcribe to captions", "canvas_media_transcribe"),
        ("generate music voice sfx", "canvas_generate_audio"),
        ("choose models and chips", "canvas_models"),
        ("wait for generation", "canvas_generation_status"),
        ("export a video", "canvas_render_start"),
        ("watch an export", "canvas_render_status"),
        ("cancel an export", "canvas_render_cancel"),
    ];
    let skill: String = skill_files("exec-video-guide")
        .unwrap()
        .iter()
        .map(|f| f.contents)
        .collect();
    for (capability, tool) in capabilities {
        let door_only = matches!(*tool, "timeline_verify" | "motion_params");
        assert!(
            door_only || CANVAS_TOOLS.contains(tool),
            "{capability}: {tool}"
        );
        assert!(
            skill.contains(tool),
            "{capability}: skill never names {tool}"
        );
    }
}

#[test]
fn skill_ships_recipes_and_troubleshooting_and_the_entry_points_to_them() {
    let files = skill_files("exec-video-guide").unwrap();
    let entry = skill_body("exec-video-guide").unwrap();
    for name in ["recipes.md", "troubleshooting.md"] {
        let file = files
            .iter()
            .find(|f| f.path == name)
            .unwrap_or_else(|| panic!("{name} missing"));
        assert!(file.contents.lines().count() < 120, "{name}");
        assert!(entry.contains(name), "SKILL.md must point to {name}");
    }
    assert!(entry.lines().count() < 120);
    let recipes = files
        .iter()
        .find(|f| f.path == "recipes.md")
        .unwrap()
        .contents;
    for heading in [
        "Product teaser",
        "Explainer",
        "UI demo",
        "B-roll montage",
        "Logo sting",
    ] {
        assert!(recipes.contains(heading), "recipes.md missing {heading}");
    }
    let trouble = files
        .iter()
        .find(|f| f.path == "troubleshooting.md")
        .unwrap()
        .contents;
    for code in [
        "invalid_request",
        "not_found",
        "conflict",
        "busy",
        "agent_busy",
        "unavailable",
        "not_enough_memory",
        "engine_unavailable",
        "corrupt_media",
        "disk_full",
        "join_mismatch",
        "overlap",
        "op_index",
        "exec_no_network",
        "exec_nondeterministic",
        "exec_webkit_unsupported",
        "exec_param_undeclared",
        "exec_duration_overrun",
        "text_overflow",
        "unsafe_zone",
    ] {
        assert!(trouble.contains(code), "troubleshooting.md missing {code}");
    }
    assert!(
        trouble.contains("Preview differs from export"),
        "preview vs export checklist"
    );
    assert!(
        trouble.contains("ducking") || trouble.contains("gainDb"),
        "audio checklist"
    );
}

#[test]
fn instruction_text_covers_the_video_loop_and_stays_plain() {
    let text = super::INSTRUCTIONS;
    for needle in [
        "canvas_generate_audio",
        "canvas_generation_status",
        "canvas_timeline_read",
        "canvas_timeline_edit",
        "canvas_motion_write",
        "canvas_motion_check",
        "canvas_timeline_look",
        "canvas_render_start",
        "exec-video-guide",
    ] {
        assert!(text.contains(needle), "INSTRUCTIONS missing {needle}");
    }
    assert!(text.contains("only when asked"));
    assert!(!text.contains('\u{2014}'));
    assert!(text.len() < 6 * 1024, "instruction text stays short");
}
