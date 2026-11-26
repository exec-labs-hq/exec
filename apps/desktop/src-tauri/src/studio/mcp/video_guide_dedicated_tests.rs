//! The video editor has its own tools: the skill teaches only `video_*` calls and points at its workflow and review pages.
use exec_domain::orchestration::skills::{skill_body, skill_files};
use exec_mcp_protocol::canvas::CANVAS_TOOLS;
use exec_mcp_protocol::external::VIDEO_TOOLS;

#[test]
fn the_video_skill_teaches_only_video_tools_across_all_chapters_and_ships_workflow_and_review() {
    let files = skill_files("exec-video-guide").expect("registered");
    for page in ["workflow.md", "review.md"] {
        assert!(files.iter().any(|f| f.path == page), "{page} is published");
    }
    let entry = skill_body("exec-video-guide").expect("SKILL.md");
    assert!(entry.contains("workflow.md") && entry.contains("review.md"));

    let disallowed_canvas_tools: Vec<&str> = CANVAS_TOOLS
        .iter()
        .copied()
        .filter(|t| t.starts_with("canvas_"))
        .collect();
    assert!(!disallowed_canvas_tools.is_empty());

    let mut blocks = 0;
    for file in files {
        for banned in &disallowed_canvas_tools {
            assert!(
                !file.contents.contains(banned),
                "{} references disallowed Canvas tool {banned}",
                file.path
            );
        }
        assert!(
            !file
                .contents
                .contains(r#""mediaKind":"image","src":null,"pending""#),
            "{} claims unsupported pending image clip",
            file.path
        );
        let mut rest = file.contents;
        while let Some(start) = rest.find("```call\n") {
            let after = &rest[start + "```call\n".len()..];
            let tool = after.split_whitespace().next().expect("tool name");
            assert!(
                VIDEO_TOOLS.contains(&tool),
                "{} calls non-video tool {tool}",
                file.path
            );
            blocks += 1;
            rest = &after[after.find("```").expect("closing fence") + 3..];
        }
    }
    assert!(blocks >= 8);
}

#[test]
fn every_video_tool_is_prefixed_video_and_the_toolset_is_exactly_those() {
    for tool in VIDEO_TOOLS {
        assert!(tool.starts_with("video_"), "{tool}");
        assert!(CANVAS_TOOLS.contains(&tool), "{tool}");
    }
    let prefixed = CANVAS_TOOLS
        .iter()
        .filter(|t| t.starts_with("video_"))
        .count();
    assert_eq!(prefixed, VIDEO_TOOLS.len());
}

#[test]
fn every_guide_example_that_updates_a_motion_clip_carries_the_read_token() {
    for file in skill_files("exec-video-guide").expect("registered") {
        for line in file
            .contents
            .lines()
            .filter(|l| l.trim_start().starts_with("video_motion_write {"))
        {
            if line.contains(r#""clip":"#) {
                assert!(
                    line.contains(r#""expected_version":"#),
                    "{}: {line}",
                    file.path
                );
            }
        }
    }
}
