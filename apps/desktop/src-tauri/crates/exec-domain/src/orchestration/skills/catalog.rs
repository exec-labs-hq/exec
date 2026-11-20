use super::reviewer_guide::REVIEWER_GUIDE_FILES;

/// The hidden file that proves a skill directory is Exec's to manage.
pub const MANAGED_MARKER: &str = ".exec-managed";

/// One declared file in a built-in skill directory.
#[derive(Clone, Copy)]
pub struct SkillFile {
    /// A single file name beneath the skill directory.
    pub path: &'static str,
    /// The complete UTF-8 file content.
    pub contents: &'static str,
}

/// One publishable skill and every file Exec owns within its directory.
pub struct Skill {
    /// The directory name under each destination's `skills` folder.
    pub name: &'static str,
    /// Declared files, including the required `SKILL.md` entrypoint.
    pub files: &'static [SkillFile],
}

pub fn skills() -> [Skill; 10] {
    [
        Skill {
            name: "exec-reviewer-guide",
            files: REVIEWER_GUIDE_FILES,
        },
        Skill {
            name: "exec-planner-guide",
            files: super::planner_guide::PLANNER_GUIDE_FILES,
        },
        Skill {
            name: "exec-loops-guide",
            files: super::loops_guide::LOOPS_GUIDE_FILES,
        },
        Skill {
            name: "exec-memory-guide",
            files: super::memory_guide::MEMORY_GUIDE_FILES,
        },
        Skill {
            name: "exec-computer-use",
            files: super::computer_use::COMPUTER_USE_FILES,
        },
        Skill {
            name: "exec-canvas-guide",
            files: super::canvas_guide::CANVAS_GUIDE_FILES,
        },
        Skill {
            name: "exec-video-guide",
            files: super::video_guide::VIDEO_GUIDE_FILES,
        },
        Skill {
            name: "exec-artifacts-guide",
            files: super::artifacts_guide::ARTIFACTS_GUIDE_FILES,
        },
        super::orchestrator::swarm_orchestrator(),
        super::personal_coordinator::personal_coordinator(),
    ]
}

pub fn computer_use_skill() -> Skill {
    super::computer_use::computer_use_skill()
}

/// Files an older Exec published for `skill` and this one no longer declares.
pub(super) fn retired_files(skill: &str) -> &'static [&'static str] {
    match skill {
        "exec-computer-use" => super::computer_use::RETIRED_FILES,
        _ => &[],
    }
}

pub fn planner_guide() -> Skill {
    super::planner_guide::planner_guide()
}

/// The `SKILL.md` entrypoint shown in Skills and Roles.
pub fn skill_body(name: &str) -> Option<&'static str> {
    skill_files(name)?
        .iter()
        .find(|file| file.path == "SKILL.md")
        .map(|file| file.contents)
}

/// Every declared document, for publishing and CLI contract tests.
pub fn skill_files(name: &str) -> Option<&'static [SkillFile]> {
    skills()
        .into_iter()
        .find(|skill| skill.name == name)
        .map(|skill| skill.files)
}

/// The reviewer guide Exec publishes into agent skill folders.
pub fn reviewer_guide() -> Skill {
    Skill {
        name: "exec-reviewer-guide",
        files: REVIEWER_GUIDE_FILES,
    }
}
