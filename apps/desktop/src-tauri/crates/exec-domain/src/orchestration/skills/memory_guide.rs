//! Four immutable documents for checked, scoped memory notes.

use super::catalog::SkillFile;

pub(super) const MEMORY_GUIDE_FILES: &[SkillFile] = &[
    SkillFile {
        path: "SKILL.md",
        contents: include_str!("memory_guide/SKILL.md"),
    },
    SkillFile {
        path: "note-format.md",
        contents: include_str!("memory_guide/note-format.md"),
    },
    SkillFile {
        path: "tool-reference.md",
        contents: include_str!("memory_guide/tool-reference.md"),
    },
    SkillFile {
        path: "grep-recipes.md",
        contents: include_str!("memory_guide/grep-recipes.md"),
    },
];
