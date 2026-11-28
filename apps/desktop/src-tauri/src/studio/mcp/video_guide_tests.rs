//! Fail-before-fix tests for `exec-video-guide` skill registration, metadata, limits, and descriptor call validation.
use exec_domain::orchestration::skills::{discover_all_skills, skill_body, skill_files};
use serde_json::Value;

use super::provider::strict_top_level;
use super::route::{kind, route, Kind, TOOLS};
use super::schemas::descriptors;

fn validate_against_schema(schema: &Value, value: &Value, path: &str) {
    if let Some(variants) = schema.get("anyOf").or_else(|| schema.get("oneOf")) {
        let list = variants.as_array().expect("union array");
        assert!(
            list.iter().any(|variant| matches_schema(variant, value)),
            "{path}: {value} matched none of union variants"
        );
        return;
    }
    assert!(
        matches_schema(schema, value),
        "{path}: {value} failed schema {schema}"
    );
}

fn matches_schema(schema: &Value, value: &Value) -> bool {
    if let Some(all) = schema.get("allOf").and_then(Value::as_array) {
        if !all.iter().all(|v| matches_schema(v, value)) {
            return false;
        }
    }
    if let Some(one) = schema.get("oneOf").and_then(Value::as_array) {
        if one.iter().filter(|v| matches_schema(v, value)).count() != 1 {
            return false;
        }
    }
    if let Some(variants) = schema.get("anyOf") {
        let list = variants.as_array().unwrap();
        if !list.iter().any(|v| matches_schema(v, value)) {
            return false;
        }
    }
    if let Some(expected_type) = schema.get("type").and_then(Value::as_str) {
        let ok = match expected_type {
            "object" => value.is_object(),
            "array" => value.is_array(),
            "string" => value.is_string(),
            "integer" => value.as_i64().is_some() || value.as_u64().is_some(),
            "number" => value.is_number(),
            "boolean" => value.is_boolean(),
            "null" => value.is_null(),
            _ => false,
        };
        if !ok {
            return false;
        }
    }
    if let Some(allowed) = schema.get("enum").and_then(Value::as_array) {
        if !allowed.contains(value) {
            return false;
        }
    }
    if let Some(text) = value.as_str() {
        if schema
            .get("minLength")
            .and_then(Value::as_u64)
            .is_some_and(|min| (text.len() as u64) < min)
        {
            return false;
        }
        if schema
            .get("maxLength")
            .and_then(Value::as_u64)
            .is_some_and(|max| (text.len() as u64) > max)
        {
            return false;
        }
    }
    if let Some(num) = value.as_f64() {
        if schema
            .get("minimum")
            .and_then(Value::as_f64)
            .is_some_and(|min| num < min)
        {
            return false;
        }
        if schema
            .get("maximum")
            .and_then(Value::as_f64)
            .is_some_and(|max| num > max)
        {
            return false;
        }
    }
    if let Some(items) = value.as_array() {
        if schema
            .get("minItems")
            .and_then(Value::as_u64)
            .is_some_and(|min| (items.len() as u64) < min)
        {
            return false;
        }
        if schema
            .get("maxItems")
            .and_then(Value::as_u64)
            .is_some_and(|max| (items.len() as u64) > max)
        {
            return false;
        }
        if let Some(item_schema) = schema.get("items") {
            if items.iter().any(|item| !matches_schema(item_schema, item)) {
                return false;
            }
        }
    }
    if let Some(obj) = value.as_object() {
        if let Some(req) = schema.get("required").and_then(Value::as_array) {
            if req
                .iter()
                .filter_map(Value::as_str)
                .any(|key| !obj.contains_key(key))
            {
                return false;
            }
        }
        let props = schema.get("properties").and_then(Value::as_object);
        let strict = schema.get("additionalProperties") == Some(&Value::Bool(false));
        for (key, val) in obj {
            match props.and_then(|p| p.get(key)) {
                Some(prop_schema) => {
                    if !matches_schema(prop_schema, val) {
                        return false;
                    }
                }
                None if strict => return false,
                None => {}
            }
        }
    }
    true
}

fn extract_call_blocks(contents: &str) -> Vec<String> {
    let mut blocks = Vec::new();
    let mut rest = contents;
    while let Some(start) = rest.find("```call\n") {
        let after = &rest[start + "```call\n".len()..];
        let end = after.find("```").expect("closing fence for ```call");
        blocks.push(after[..end].trim().to_owned());
        rest = &after[end + 3..];
    }
    blocks
}

#[test]
fn exec_video_guide_is_published_with_clean_metadata_and_pointers() {
    let files = skill_files("exec-video-guide").expect("exec-video-guide must be registered");
    assert!(files.iter().any(|f| f.path == "SKILL.md"));
    assert!(files.iter().any(|f| f.path == "timeline.md"));
    assert!(files.iter().any(|f| f.path == "broll.md"));
    assert!(files.iter().any(|f| f.path == "music-voice.md"));
    assert!(files.iter().any(|f| f.path == "motion.md"));
    assert!(files.iter().any(|f| f.path == "motion-blocks.md"));
    assert!(files.iter().any(|f| f.path == "ui-demo.md"));
    assert!(files.iter().any(|f| f.path == "export.md"));
    assert!(files.iter().any(|f| f.path == "launch-film.md"));
    assert!(files.iter().any(|f| f.path == "original-motion.md"));

    let entry = skill_body("exec-video-guide").expect("SKILL.md body");
    assert!(entry.starts_with("---\nname: exec-video-guide\ndescription: "));
    assert!(entry.contains("timeline.md"));
    assert!(entry.contains("broll.md"));
    assert!(entry.contains("music-voice.md"));
    assert!(entry.contains("motion.md"));
    assert!(entry.contains("motion-blocks.md"));
    assert!(entry.contains("ui-demo.md"));
    assert!(entry.contains("export.md"));
    assert!(entry.contains("launch-film.md"));
    assert!(entry.contains("original-motion.md"));
    assert!(entry.contains("brand voice"));

    let banned = [
        "\u{2014}",
        "sidecar",
        "local service",
        "handshake",
        "transport",
        "rejected",
        "bridge",
    ];
    for file in files {
        let lines = file.contents.lines().count();
        assert!(
            lines < 120,
            "{} must stay under 120 lines (got {lines})",
            file.path
        );
        let lower = file.contents.to_lowercase();
        for word in banned {
            assert!(!lower.contains(word), "{} contains {word:?}", file.path);
        }
    }

    let discovered = discover_all_skills(&[]);
    let meta = discovered
        .iter()
        .find(|s| s.name == "exec-video-guide")
        .expect("discover_all_skills surfaces exec-video-guide");
    assert_eq!(meta.label, "Video guide");

    assert!(super::INSTRUCTIONS.contains("exec-video-guide"));
    let canvas_guide = skill_body("exec-canvas-guide").unwrap();
    assert!(canvas_guide.contains("exec-video-guide"));

    let timeline_doc = files
        .iter()
        .find(|f| f.path == "timeline.md")
        .unwrap()
        .contents;
    for finding in [
        "missing_src",
        "missing_media",
        "gap",
        "short_clip",
        "past_end",
        "muted_track",
        "speech_over_music",
        "silent",
        "motion_params",
    ] {
        assert!(
            timeline_doc.contains(finding),
            "timeline.md missing verify code {finding}"
        );
    }

    let broll_doc = files
        .iter()
        .find(|f| f.path == "broll.md")
        .unwrap()
        .contents;
    for topic in [
        "from_nodes",
        "fit_to_music",
        "stillMotion",
        "replace_source",
        "dissolve",
        "9:16",
        "16:9",
        "1:1",
    ] {
        assert!(broll_doc.contains(topic), "broll.md missing topic {topic}");
    }
}

#[test]
fn every_example_call_in_exec_video_guide_parses_against_descriptors_and_routes() {
    let files = skill_files("exec-video-guide").expect("exec-video-guide must be registered");
    let catalog = descriptors();
    let mut total_calls = 0usize;

    for file in files {
        for block in extract_call_blocks(file.contents) {
            let (tool, raw_json) = block
                .split_once(|c: char| c.is_ascii_whitespace())
                .unwrap_or_else(|| panic!("{}: malformed call block: {block}", file.path));
            let tool = tool.trim();
            assert!(
                TOOLS.contains(&tool),
                "{} names unknown tool {tool}",
                file.path
            );
            let args: Value = serde_json::from_str(raw_json.trim())
                .unwrap_or_else(|e| panic!("{} ({tool}): invalid JSON: {e}", file.path));
            let map = strict_top_level(tool, args.clone())
                .unwrap_or_else(|e| panic!("{} ({tool}): {}", file.path, e.message));
            let descriptor = catalog
                .iter()
                .find(|d| d.name == tool)
                .expect("descriptor exists");
            validate_against_schema(
                &descriptor.input_schema,
                &args,
                &format!("{}:{tool}", file.path),
            );
            let routed_kind = kind(tool).expect("tool kind exists");
            if matches!(routed_kind, Kind::Host) {
                route(tool, &map).unwrap_or_else(|e| {
                    panic!("{} ({tool}): route failed: {}", file.path, e.message)
                });
            }
            total_calls += 1;
        }
    }
    assert!(
        total_calls >= 6,
        "expected example calls in SKILL.md and timeline.md, got {total_calls}"
    );
}
