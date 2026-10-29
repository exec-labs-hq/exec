//! The `exec-swarm-orchestrator` skill: one front door and nine playbooks.

use super::catalog::{Skill, SkillFile};

pub(super) const SWARM_ORCHESTRATOR_FILES: &[SkillFile] = &[
    SkillFile {
        path: "SKILL.md",
        contents: include_str!("orchestrator/SKILL.md"),
    },
    SkillFile {
        path: "normal-swarm.md",
        contents: include_str!("orchestrator/normal-swarm.md"),
    },
    SkillFile {
        path: "rsi-swarm.md",
        contents: include_str!("orchestrator/rsi-swarm.md"),
    },
    SkillFile {
        path: "swarm-archiver.md",
        contents: include_str!("orchestrator/swarm-archiver.md"),
    },
    SkillFile {
        path: "delegating.md",
        contents: include_str!("orchestrator/delegating.md"),
    },
    SkillFile {
        path: "steering-and-questions.md",
        contents: include_str!("orchestrator/steering-and-questions.md"),
    },
    SkillFile {
        path: "worker-side.md",
        contents: include_str!("orchestrator/worker-side.md"),
    },
    SkillFile {
        path: "recipes.md",
        contents: include_str!("orchestrator/recipes.md"),
    },
    SkillFile {
        path: "scale-and-budgets.md",
        contents: include_str!("orchestrator/scale-and-budgets.md"),
    },
    SkillFile {
        path: "failure-recovery.md",
        contents: include_str!("orchestrator/failure-recovery.md"),
    },
];

pub fn swarm_orchestrator() -> Skill {
    Skill {
        name: "exec-swarm-orchestrator",
        files: SWARM_ORCHESTRATOR_FILES,
    }
}
