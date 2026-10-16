//! One immutable document that teaches an agent when and how to explain something with an Exec Artifact.

use super::catalog::SkillFile;

pub(super) const ARTIFACTS_GUIDE_FILES: &[SkillFile] = &[SkillFile {
    path: "SKILL.md",
    contents: include_str!("artifacts_guide/SKILL.md"),
}];
