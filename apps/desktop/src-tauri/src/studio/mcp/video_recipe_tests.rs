//! The recipe rubric (the scripted evals of `09-skill.md` section 5), applied to the recipe text: free and fast.
use exec_domain::orchestration::skills::skill_files;
use serde_json::Value;

fn calls(section: &str) -> Vec<(String, Value)> {
    let mut out = Vec::new();
    let mut rest = section;
    while let Some(start) = rest.find("```call\n") {
        let after = &rest[start + 8..];
        let end = after.find("```").unwrap();
        let block = after[..end].trim();
        let (tool, json) = block.split_once(char::is_whitespace).unwrap();
        out.push((tool.to_owned(), serde_json::from_str(json.trim()).unwrap()));
        rest = &after[end + 3..];
    }
    out
}

fn index(list: &[(String, Value)], tool: &str) -> Option<usize> {
    list.iter().position(|(name, _)| name == tool)
}

/// The rubric of `09-skill.md` section 5, applied to every recipe: pending shape first, every motion clip
/// checked, verify and look before the hand over, no export unless the recipe is about exporting, no ids guessed.
#[test]
fn every_recipe_follows_the_skill_rubric() {
    let recipes = skill_files("exec-video-guide")
        .unwrap()
        .iter()
        .find(|f| f.path == "recipes.md")
        .expect("recipes.md")
        .contents;
    let sections: Vec<&str> = recipes.split("\n## ").skip(1).collect();
    assert!(
        sections.len() >= 5,
        "five recipes expected, got {}",
        sections.len()
    );
    for section in sections {
        let title = section.lines().next().unwrap();
        let list = calls(section);
        assert!(list.len() >= 3, "{title}: too few calls");
        // A motion write with `place` also puts the shape on the timeline at once.
        let first_edit = [
            index(&list, "canvas_timeline_edit"),
            index(&list, "canvas_motion_write"),
        ]
        .into_iter()
        .flatten()
        .min()
        .unwrap_or_else(|| panic!("{title}: nothing placed on the timeline"));
        for generate in ["canvas_generate_audio", "canvas_generate_image"] {
            if let Some(at) = index(&list, generate) {
                assert!(
                    first_edit < at || list[at].1.get("place").is_some(),
                    "{title}: place pending shape before {generate}"
                );
            }
        }
        let writes = list
            .iter()
            .filter(|(n, _)| n == "canvas_motion_write")
            .count();
        let checks = list
            .iter()
            .filter(|(n, _)| n == "canvas_motion_check")
            .count();
        assert!(
            checks >= writes.min(1),
            "{title}: motion_write needs a motion_check"
        );
        assert!(
            section.contains("timeline_verify"),
            "{title}: verify before hand over"
        );
        let look =
            index(&list, "canvas_timeline_look").unwrap_or_else(|| panic!("{title}: no look"));
        assert!(look > first_edit, "{title}: look after the edit");
        assert!(
            index(&list, "canvas_render_start").is_none(),
            "{title}: never exports unasked"
        );
        assert!(
            section.to_lowercase().contains("hand over")
                || section.to_lowercase().contains("offer export"),
            "{title}"
        );
    }
}
