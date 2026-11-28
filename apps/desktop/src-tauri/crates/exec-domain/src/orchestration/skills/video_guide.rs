//! Immutable documents that teach an agent to make and edit videos in the Exec video editor.

use super::catalog::SkillFile;

pub(super) const VIDEO_GUIDE_FILES: &[SkillFile] = &[
    SkillFile {
        path: "SKILL.md",
        contents: include_str!("video_guide/SKILL.md"),
    },
    SkillFile {
        path: "templates.md",
        contents: include_str!("video_guide/templates.md"),
    },
    SkillFile {
        path: "workflow.md",
        contents: include_str!("video_guide/workflow.md"),
    },
    SkillFile {
        path: "review.md",
        contents: include_str!("video_guide/review.md"),
    },
    SkillFile {
        path: "timeline.md",
        contents: include_str!("video_guide/timeline.md"),
    },
    SkillFile {
        path: "broll.md",
        contents: include_str!("video_guide/broll.md"),
    },
    SkillFile {
        path: "music-voice.md",
        contents: include_str!("video_guide/music-voice.md"),
    },
    SkillFile {
        path: "motion.md",
        contents: include_str!("video_guide/motion.md"),
    },
    SkillFile {
        path: "motion-3d.md",
        contents: include_str!("video_guide/motion-3d.md"),
    },
    SkillFile {
        path: "programmatic-3d-directory.md",
        contents: include_str!("video_guide/programmatic-3d-directory.md"),
    },
    SkillFile {
        path: "motion-blocks.md",
        contents: include_str!("video_guide/motion-blocks.md"),
    },
    SkillFile {
        path: "ui-demo.md",
        contents: include_str!("video_guide/ui-demo.md"),
    },
    SkillFile {
        path: "export.md",
        contents: include_str!("video_guide/export.md"),
    },
    SkillFile {
        path: "recipes.md",
        contents: include_str!("video_guide/recipes.md"),
    },
    SkillFile {
        path: "original-motion.md",
        contents: include_str!("video_guide/original-motion.md"),
    },
    SkillFile {
        path: "launch-film.md",
        contents: include_str!("video_guide/launch-film.md"),
    },
    SkillFile {
        path: "storyboard.md",
        contents: include_str!("video_guide/storyboard.md"),
    },
    SkillFile {
        path: "troubleshooting.md",
        contents: include_str!("video_guide/troubleshooting.md"),
    },
];

#[cfg(test)]
mod tests {
    use super::*;

    /// `video_timeline_look` renders at most 6 timestamps per call.
    #[test]
    fn timeline_look_examples_stay_within_the_timestamp_limit() {
        for file in VIDEO_GUIDE_FILES {
            for line in file
                .contents
                .lines()
                .filter(|l| l.contains("video_timeline_look {"))
            {
                if let Some(start) = line.find("\"times\":[") {
                    let rest = &line[start + 9..];
                    let n = rest[..rest.find(']').unwrap_or(0)].split(',').count();
                    assert!(n <= 6, "{}: {} times in `{}`", file.path, n, line);
                }
            }
            assert!(
                !file
                    .contents
                    .contains("at 8 times including the first frame and the last.\n"),
                "{}: unbatched 8-timestamp instruction",
                file.path
            );
        }
    }

    /// The storyboard guide gives one procedure each for a plan-only scene, a motion clip and a media clip,
    /// and never tells an agent to approve or to set the rendered still.
    #[test]
    fn storyboard_guide_has_one_procedure_per_scene_kind_and_leaves_approval_to_the_person() {
        let guide = VIDEO_GUIDE_FILES
            .iter()
            .find(|f| f.path == "storyboard.md")
            .expect("storyboard guide is shipped")
            .contents;
        for heading in [
            "## Revise a plan-only scene",
            "## Revise a motion clip",
            "## Revise a media clip",
        ] {
            assert!(guide.contains(heading), "missing `{heading}`");
        }
        for needed in [
            "expected_version",
            "allow_discard",
            "replace_source",
            "Never send `approve`",
        ] {
            assert!(guide.contains(needed), "missing `{needed}`");
        }
        assert!(!guide.contains("\"kind\":\"approve\""));
        let skill = VIDEO_GUIDE_FILES
            .iter()
            .find(|f| f.path == "SKILL.md")
            .unwrap()
            .contents;
        assert!(skill.contains("storyboard.md"));
    }
}
