//! Four immutable documents that teach an agent to design on an Exec Canvas, discover its tools and build a design as code.

use super::catalog::SkillFile;

pub(super) const CANVAS_GUIDE_FILES: &[SkillFile] = &[
    SkillFile {
        path: "SKILL.md",
        contents: include_str!("canvas_guide/SKILL.md"),
    },
    SkillFile {
        path: "jsx-cheatsheet.md",
        contents: include_str!("canvas_guide/jsx-cheatsheet.md"),
    },
    SkillFile {
        path: "design-recipes.md",
        contents: include_str!("canvas_guide/design-recipes.md"),
    },
    SkillFile {
        path: "build-as-code.md",
        contents: include_str!("canvas_guide/build-as-code.md"),
    },
];
