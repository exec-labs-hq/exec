//! The canvas guide and the tools it teaches are one checked contract: it may name only tools that exist.
use std::collections::BTreeSet;

use exec_domain::orchestration::skills::skill_files;
use serde_json::Value;

use super::open_args::parse_open;
use super::provider::strict_top_level;
use super::route::TOOLS;
use super::schemas;

fn tool_names(text: &str) -> BTreeSet<String> {
    let mut found = BTreeSet::new();
    for word in text.split(|c: char| !(c.is_ascii_alphanumeric() || c == '_')) {
        if word.starts_with("canvas_") && word.len() > "canvas_".len() {
            found.insert(word.to_owned());
        }
    }
    found
}

#[test]
fn the_guide_names_only_canvas_tools_that_exist_and_every_door_appears_in_it() {
    let files = skill_files("exec-canvas-guide").expect("the guide is published with Exec");
    let mut named = BTreeSet::new();
    for file in files {
        assert!(
            file.contents.lines().count() < 300,
            "{} is too long",
            file.path
        );
        named.extend(tool_names(file.contents));
    }
    for name in &named {
        assert!(
            TOOLS.contains(&name.as_str()),
            "the guide names {name}, which is not a canvas tool"
        );
    }
    for door in [
        "canvas_tools",
        "canvas_tool_schema",
        "canvas_call",
        "canvas_apply",
    ] {
        assert!(named.contains(door), "the guide never mentions {door}");
    }
}

#[test]
fn the_guide_entrypoint_declares_its_name_and_covers_what_an_agent_needs() {
    let files = skill_files("exec-canvas-guide").unwrap();
    let skill = files
        .iter()
        .find(|file| file.path == "SKILL.md")
        .unwrap()
        .contents;
    assert!(skill.starts_with("---\nname: exec-canvas-guide\n"));
    for path in ["jsx-cheatsheet.md", "design-recipes.md", "build-as-code.md"] {
        assert!(files.iter().any(|file| file.path == path), "{path}");
        assert!(skill.contains(path), "SKILL.md must point to {path}");
    }
    assert!(skill.contains("canvas_generate_image"));
    assert!(
        skill.contains("Never ask which canvas"),
        "the routing rule must stop the agent asking which canvas to use"
    );
}

#[test]
fn the_build_guide_uses_the_fields_the_tools_return() {
    let files = skill_files("exec-canvas-guide").unwrap();
    let guide = files
        .iter()
        .find(|file| file.path == "build-as-code.md")
        .unwrap()
        .contents;
    for field in ["folder", "worktree", "`media`", "`generation`", "`assets`"] {
        assert!(
            guide.contains(field),
            "build-as-code.md never mentions {field}"
        );
    }
    assert!(super::INSTRUCTIONS.contains("build-as-code.md"));
}

#[test]
fn the_always_injected_instructions_name_only_canvas_tools_that_exist() {
    for name in tool_names(super::INSTRUCTIONS) {
        assert!(
            TOOLS.contains(&name.as_str()),
            "the instructions name {name}, which is not a canvas tool"
        );
    }
}

fn guide_file(path: &str) -> &'static str {
    skill_files("exec-canvas-guide")
        .unwrap()
        .iter()
        .find(|file| file.path == path)
        .unwrap_or_else(|| panic!("{path} is published"))
        .contents
}

/// The keys an arguments object must carry: the descriptor's own, or its `action` variant's.
fn required_keys(schema: &Value, args: &serde_json::Map<String, Value>) -> Vec<String> {
    let variant = schema["oneOf"].as_array().and_then(|variants| {
        let action = args.get("action")?;
        variants
            .iter()
            .find(|variant| &variant["properties"]["action"]["const"] == action)
    });
    let source = variant.unwrap_or(schema);
    source["required"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|key| key.as_str().map(str::to_owned))
        .collect()
}

#[test]
fn the_exact_calls_in_the_guide_are_calls_the_tools_accept() {
    let skill = guide_file("SKILL.md");
    let block = skill
        .split("```calls\n")
        .nth(1)
        .and_then(|rest| rest.split("```").next())
        .expect("SKILL.md has a calls block");
    let descriptors = schemas::descriptors();
    let mut seen = BTreeSet::new();
    for line in block.lines().filter(|line| !line.trim().is_empty()) {
        let (tool, json) = line
            .split_once(' ')
            .expect("a tool name, then its arguments");
        assert!(TOOLS.contains(&tool), "{tool} is not a canvas tool");
        let args: Value = serde_json::from_str(json).unwrap_or_else(|e| panic!("{line}: {e}"));
        let map = strict_top_level(tool, args).unwrap_or_else(|e| panic!("{line}: {}", e.message));
        if tool == "canvas_open" {
            // `canvas_open` validates its own shape; the example must pass the real parser.
            parse_open(&map, Some("/worktree")).unwrap_or_else(|e| panic!("{line}: {}", e.message));
        } else {
            let descriptor = descriptors.iter().find(|item| item.name == tool).unwrap();
            for key in required_keys(&descriptor.input_schema, &map) {
                assert!(map.contains_key(&key), "{line} lacks `{key}`");
            }
        }
        if tool == "canvas_update" {
            let allowed = &descriptors
                .iter()
                .find(|item| item.name == tool)
                .unwrap()
                .input_schema["properties"]["updates"]["items"]["properties"]["props"]
                ["properties"];
            for update in map["updates"].as_array().unwrap() {
                for prop in update["props"].as_object().unwrap().keys() {
                    assert!(
                        allowed.get(prop).is_some(),
                        "{line}: `{prop}` is not an update prop"
                    );
                }
            }
        }
        seen.insert(tool.to_owned());
    }
    // The calls an agent needs for the loop must all be shown, so none is learned by trial and error.
    for tool in [
        "canvas_open",
        "canvas_render_jsx",
        "canvas_screenshot",
        "canvas_read",
        "canvas_update",
        "canvas_structure",
        "canvas_variables",
        "canvas_generate_image",
        "canvas_generation_status",
    ] {
        assert!(seen.contains(tool), "the guide shows no example of {tool}");
    }
}

#[test]
fn the_documented_read_bounds_are_the_schemas_bounds() {
    let read = schemas::descriptors()
        .into_iter()
        .find(|item| item.name == "canvas_read")
        .unwrap();
    assert_eq!(read.input_schema["properties"]["limit"]["maximum"], 400);
    assert_eq!(read.input_schema["properties"]["depth"]["maximum"], 6);
    assert!(guide_file("SKILL.md").contains("`depth` 1 to 6 and `limit` 1 to 400"));
}

#[test]
fn the_always_injected_instructions_teach_the_skeleton_first_flow() {
    for needed in [
        "skeleton",
        "replace_id",
        "{\"create\":{\"title\"",
        "short name",
    ] {
        assert!(
            super::INSTRUCTIONS.contains(needed),
            "instructions lack {needed}"
        );
    }
    let skill = guide_file("SKILL.md");
    // Skeleton-first is for new screens; editing a canvas that has content still starts with one read.
    for needed in [
        "Skeleton",
        "replace_id",
        "already has content, `canvas_read`",
    ] {
        assert!(skill.contains(needed), "SKILL.md lacks {needed}");
    }
}

fn char_window(text: &str, center: usize, before: usize, after: usize) -> &str {
    let mut start = center.saturating_sub(before);
    while !text.is_char_boundary(start) {
        start -= 1;
    }
    let mut end = (center + after).min(text.len());
    while !text.is_char_boundary(end) {
        end += 1;
    }
    &text[start..end]
}

fn assert_untrusted_style_guidance(label: &str, text: &str) {
    assert!(text.contains("style"), "{label} must mention style");
    assert!(!text.contains("AGENTS.md"), "{label} mentions AGENTS.md");
    let lower = text.to_ascii_lowercase();
    let required = [
        "untrusted",
        "visual",
        "never",
        "paid",
        "generat",
        "export",
        "read",
        "delet",
    ];
    let guarded = lower.match_indices("style").any(|(idx, _)| {
        let window = char_window(&lower, idx, 200, 380);
        required.iter().all(|term| window.contains(term))
    });
    assert!(
        guarded,
        "{label} must frame style as untrusted visual notes"
    );
}

#[test]
fn every_guide_frames_open_style_as_untrusted_visual_notes_without_agents_md_pointer() {
    assert_untrusted_style_guidance("studio instructions", super::INSTRUCTIONS);
    for skill in ["exec-canvas-guide", "exec-video-guide"] {
        for file in skill_files(skill).unwrap() {
            assert!(
                !file.contents.contains("AGENTS.md"),
                "{skill}/{}",
                file.path
            );
        }
    }
    assert_untrusted_style_guidance("canvas SKILL.md", guide_file("SKILL.md"));
    let video = skill_files("exec-video-guide")
        .unwrap()
        .iter()
        .find(|file| file.path == "SKILL.md")
        .unwrap()
        .contents;
    assert_untrusted_style_guidance("video SKILL.md", video);
}
