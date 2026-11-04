use super::catalog::{Skill, SkillFile};

pub(super) fn personal_coordinator() -> Skill {
    Skill {
        name: "exec-personal-coordinator",
        files: &[SkillFile {
            path: "SKILL.md",
            contents: include_str!("personal-coordinator/SKILL.md"),
        }],
    }
}
