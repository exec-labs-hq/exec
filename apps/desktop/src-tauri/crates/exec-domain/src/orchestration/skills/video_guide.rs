//! Immutable documents that teach an agent to make and edit videos on an Exec Canvas.

use super::catalog::SkillFile;

pub(super) const VIDEO_GUIDE_FILES: &[SkillFile] = &[
    SkillFile {
        path: "SKILL.md",
        contents: include_str!("video_guide/SKILL.md"),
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
        path: "troubleshooting.md",
        contents: include_str!("video_guide/troubleshooting.md"),
    },
];
