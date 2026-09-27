use std::path::{Path, PathBuf};
#[cfg(unix)]
use std::process::Command;

use crate::store::Store;

use super::catalog::{skills, Skill, SkillFile, MANAGED_MARKER};
use super::files::{publish_one, Outcome};
use super::{
    publish_computer_use_skill, publish_first_use, publish_planning_skill, publish_review_skill,
    publish_worker_skill, repair,
};

const TEST_FILES_V1: &[SkillFile] = &[
    SkillFile {
        path: "SKILL.md",
        contents: "# Test skill\n",
    },
    SkillFile {
        path: "planning.md",
        contents: "first planning document\n",
    },
];

const TEST_FILES_REORDERED: &[SkillFile] = &[
    SkillFile {
        path: "planning.md",
        contents: "first planning document\n",
    },
    SkillFile {
        path: "SKILL.md",
        contents: "# Test skill\n",
    },
];

const TEST_FILES_V2: &[SkillFile] = &[
    SkillFile {
        path: "SKILL.md",
        contents: "# Test skill\n",
    },
    SkillFile {
        path: "planning.md",
        contents: "changed planning document\n",
    },
];

fn store() -> Store {
    Store::open_in_memory().unwrap()
}

#[test]
fn a_first_publish_writes_plain_files_without_marker() {
    let home = tempdir();
    std::fs::create_dir_all(home.path().join(".claude")).unwrap();
    let store = store();
    publish_first_use(&store, home.path(), 1);

    let directory = home.path().join(".claude/skills/exec-orchestrator");
    let body = std::fs::read_to_string(directory.join("SKILL.md")).unwrap();
    assert!(body.contains("Exec Orchestrator"));
    assert!(
        !body.to_lowercase().contains("hash") && !body.contains("version:"),
        "the vendor file carries no visible version or hash"
    );
    assert!(!directory.join(MANAGED_MARKER).exists());
    assert!(body.contains("exec-planning"));
    let planning = home.path().join(".claude/skills/exec-planning/SKILL.md");
    assert!(std::fs::read_to_string(planning)
        .unwrap()
        .contains("# Exec Planning"));
    let planning_dir = home.path().join(".claude/skills/exec-planning");
    for path in [
        "artifact-contract.md",
        "plan-template.md",
        "technical-prd-template.md",
        "design-prd-template.md",
        "planning-driver.py",
    ] {
        assert!(planning_dir.join(path).is_file(), "missing {path}");
    }
    assert!(
        std::fs::read_to_string(planning_dir.join("artifact-contract.md"))
            .unwrap()
            .contains(".exec/goals/<goal-slug>/runs/<run-id>")
    );

    let cu_dir = home.path().join(".claude/skills/exec-computer-use");
    assert!(cu_dir.join("SKILL.md").exists());
    assert!(!cu_dir.join("driver.py").exists());

    let recorded = store.skill_installations().unwrap();
    assert!(recorded
        .iter()
        .any(|entry| entry.destination == "claude" && entry.state == "installed"));
}

#[test]
fn a_missing_parent_is_simply_not_published_to() {
    let home = tempdir();
    // Neither ~/.agents nor ~/.claude exists.
    let store = store();
    publish_first_use(&store, home.path(), 1);
    assert!(store.skill_installations().unwrap().is_empty());
    assert!(!home.path().join(".claude").exists());
}

#[test]
fn a_retired_mcp_skill_is_withdrawn_only_from_exec_managed_directories() {
    let home = tempdir();
    std::fs::create_dir_all(home.path().join(".agents/skills/exec-mcp-tools")).unwrap();
    let retired = home.path().join(".agents/skills/exec-mcp-tools");
    std::fs::write(
        retired.join("SKILL.md"),
        "---\nname: exec-mcp-tools\n---\n\n# Exec MCP Tools\n",
    )
    .unwrap();
    let store = store();
    store
        .record_skill_installation("agents", "exec-mcp-tools", "installed", None, 1)
        .unwrap();

    publish_first_use(&store, home.path(), 2);

    assert!(!retired.exists());
    assert!(store
        .skill_installations()
        .unwrap()
        .iter()
        .all(|entry| entry.skill_name != "exec-mcp-tools"));
}

#[test]
fn a_retired_mcp_skill_without_exec_installation_is_left_untouched() {
    let home = tempdir();
    let retired = home.path().join(".agents/skills/exec-mcp-tools");
    std::fs::create_dir_all(&retired).unwrap();
    std::fs::write(
        retired.join("SKILL.md"),
        "---\nname: exec-mcp-tools\n---\n\n# User-owned MCP notes\n",
    )
    .unwrap();
    let store = store();

    publish_first_use(&store, home.path(), 2);

    assert!(retired.exists());
}

#[test]
fn a_conflicting_user_directory_is_left_untouched() {
    let home = tempdir();
    let directory = home.path().join(".agents/skills/exec-orchestrator");
    std::fs::create_dir_all(&directory).unwrap();
    std::fs::write(directory.join("SKILL.md"), "the user's own skill").unwrap();
    let store = store();
    publish_first_use(&store, home.path(), 1);

    assert_eq!(
        std::fs::read_to_string(directory.join("SKILL.md")).unwrap(),
        "the user's own skill",
        "a directory Exec did not create is never overwritten"
    );
    let recorded = store.skill_installations().unwrap();
    assert!(recorded.iter().any(|entry| entry.destination == "agents"
        && entry.skill_name == "exec-orchestrator"
        && entry.state == "conflict"));
}

#[test]
fn a_second_launch_does_not_rewrite_a_managed_file() {
    let home = tempdir();
    std::fs::create_dir_all(home.path().join(".claude")).unwrap();
    let store = store();
    publish_first_use(&store, home.path(), 1);
    let path = home.path().join(".claude/skills/exec-worker/SKILL.md");
    std::fs::write(&path, "edited between launches").unwrap();
    publish_first_use(&store, home.path(), 2);
    assert_eq!(
        std::fs::read_to_string(&path).unwrap(),
        "edited between launches",
        "first-use publication does not run again over a managed file"
    );
}

#[test]
fn a_launch_refreshes_a_managed_file_when_the_canonical_body_changed() {
    let home = tempdir();
    std::fs::create_dir_all(home.path().join(".claude")).unwrap();
    let store = store();
    publish_first_use(&store, home.path(), 1);
    let dir = home.path().join(".claude/skills/exec-orchestrator");
    // Simulate a stale managed copy from an older Exec: an out-of-date body and
    // an older recorded catalog fingerprint in store.
    std::fs::write(dir.join("SKILL.md"), "stale body from an older Exec").unwrap();
    store
        .record_skill_installation(
            "claude",
            "exec-orchestrator",
            "installed",
            Some("0000000000000000"),
            1,
        )
        .unwrap();
    publish_first_use(&store, home.path(), 2);
    assert!(
        std::fs::read_to_string(dir.join("SKILL.md"))
            .unwrap()
            .contains("Exec Orchestrator"),
        "a managed skill that drifted from the catalog is refreshed on the next launch"
    );
}

#[test]
fn a_support_file_change_refreshes_sorted_declared_files_without_touching_unknown_files() {
    let home = tempdir();
    let directory = home.path().join("skills/test-skill");
    let first = Skill {
        name: "test-skill",
        files: TEST_FILES_V1,
    };
    let reordered = Skill {
        name: "test-skill",
        files: TEST_FILES_REORDERED,
    };
    let changed = Skill {
        name: "test-skill",
        files: TEST_FILES_V2,
    };

    assert!(matches!(
        publish_one(&directory, &first),
        Outcome::Installed
    ));
    std::fs::write(directory.join("notes.md"), "person-owned notes").unwrap();
    assert!(matches!(
        publish_one(&directory, &reordered),
        Outcome::AlreadyManaged
    ));
    assert!(matches!(
        publish_one(&directory, &changed),
        Outcome::Installed
    ));
    assert_eq!(
        std::fs::read_to_string(directory.join("planning.md")).unwrap(),
        "changed planning document\n"
    );
    assert_eq!(
        std::fs::read_to_string(directory.join("notes.md")).unwrap(),
        "person-owned notes"
    );
}

#[test]
fn a_failed_support_refresh_does_not_advance_the_entrypoint() {
    let home = tempdir();
    let directory = home.path().join("skills/test-skill");
    let first = Skill {
        name: "test-skill",
        files: TEST_FILES_V1,
    };
    let changed = Skill {
        name: "test-skill",
        files: TEST_FILES_V2,
    };
    assert!(matches!(
        publish_one(&directory, &first),
        Outcome::Installed
    ));
    let entrypoint = directory.join("SKILL.md");
    let original_entrypoint = std::fs::read_to_string(&entrypoint).unwrap();
    std::fs::remove_file(directory.join("planning.md")).unwrap();
    std::fs::create_dir(directory.join("planning.md")).unwrap();

    assert!(matches!(
        publish_one(&directory, &changed),
        Outcome::Unavailable
    ));
    assert_eq!(
        std::fs::read_to_string(&entrypoint).unwrap(),
        original_entrypoint
    );
}

#[test]
fn repair_rewrites_a_managed_file_but_still_refuses_a_conflict() {
    let home = tempdir();
    std::fs::create_dir_all(home.path().join(".claude")).unwrap();
    let store = store();
    publish_first_use(&store, home.path(), 1);
    let path = home.path().join(".claude/skills/exec-worker/SKILL.md");
    let notes = path.parent().unwrap().join("notes.md");
    std::fs::write(&path, "damaged").unwrap();
    std::fs::write(&notes, "keep this").unwrap();
    repair(&store, home.path(), 2);
    assert!(std::fs::read_to_string(&path)
        .unwrap()
        .contains("Exec Worker"));
    assert_eq!(std::fs::read_to_string(&notes).unwrap(), "keep this");

    // A conflicting user directory is still refused by repair.
    let conflict = home.path().join(".agents/skills/exec-orchestrator");
    std::fs::create_dir_all(&conflict).unwrap();
    std::fs::write(conflict.join("SKILL.md"), "mine").unwrap();
    repair(&store, home.path(), 3);
    assert_eq!(
        std::fs::read_to_string(conflict.join("SKILL.md")).unwrap(),
        "mine"
    );
}

#[cfg(unix)]
#[test]
fn a_symlinked_skill_destination_is_refused_without_following_it() {
    use std::os::unix::fs::symlink;

    let home = tempdir();
    let target = home.path().join("target");
    let directory = home.path().join(".claude/skills/exec-orchestrator");
    std::fs::create_dir_all(&target).unwrap();
    std::fs::create_dir_all(directory.parent().unwrap()).unwrap();
    symlink(&target, &directory).unwrap();
    let orchestrator = skills()
        .into_iter()
        .find(|skill| skill.name == "exec-orchestrator")
        .unwrap();

    assert!(matches!(
        publish_one(&directory, &orchestrator),
        Outcome::Conflict
    ));
    assert!(!target.join("SKILL.md").exists());
}

#[test]
fn a_refreshed_computer_use_skill_removes_the_retired_driver_and_nothing_else() {
    let worktree = tempdir();
    let directory = worktree.path().join(".agents/skills/exec-computer-use");
    std::fs::create_dir_all(&directory).unwrap();
    // A copy an older Exec published: its entrypoint and the driver it named.
    std::fs::write(
        directory.join("SKILL.md"),
        "---\nname: exec-computer-use\n---\nRun driver.py.\n",
    )
    .unwrap();
    std::fs::write(directory.join("driver.py"), "#!/usr/bin/env python3\n").unwrap();
    std::fs::write(directory.join("notes.md"), "person-owned notes").unwrap();

    assert!(publish_computer_use_skill(worktree.path()));

    let body = std::fs::read_to_string(directory.join("SKILL.md")).unwrap();
    assert!(body.contains("computer_open") && !body.contains("driver.py"));
    assert!(
        !directory.join("driver.py").exists(),
        "the retired driver is gone"
    );
    assert!(directory.join("notes.md").is_file(), "unknown files stay");
}

#[test]
fn a_retired_name_that_is_not_a_regular_file_is_left_alone() {
    let worktree = tempdir();
    let directory = worktree.path().join(".agents/skills/exec-computer-use");
    std::fs::create_dir_all(directory.join("driver.py")).unwrap();
    std::fs::write(
        directory.join("SKILL.md"),
        "---\nname: exec-computer-use\n---\n",
    )
    .unwrap();

    assert!(publish_computer_use_skill(worktree.path()));
    assert!(directory.join("driver.py").is_dir());
}

#[test]
fn review_skill_is_published_into_the_reviewed_worktree_only() {
    let worktree = tempdir();
    publish_review_skill(worktree.path()).unwrap();

    for path in [
        ".agents/skills/exec-review/SKILL.md",
        ".claude/skills/exec-review/SKILL.md",
    ] {
        let body = std::fs::read_to_string(worktree.path().join(path)).unwrap();
        assert!(body.contains("# Review"));
        assert!(body.contains(".exec/reviews/<review-run-id>.md"));
        assert!(body.contains("[ ]"));
    }
}

#[test]
fn planning_skill_is_published_into_the_plan_worktree_only() {
    let worktree = tempdir();

    publish_planning_skill(worktree.path()).unwrap();
    publish_planning_skill(worktree.path()).unwrap();

    let directory = worktree.path().join(".agents/skills/exec-planning");
    let skill = std::fs::read_to_string(directory.join("SKILL.md")).unwrap();
    let driver = std::fs::read_to_string(directory.join("planning-driver.py")).unwrap();
    assert!(skill.contains("EXEC_PLANNING_DIR"));
    assert!(skill.contains(".exec/plans"));
    assert!(driver.contains("technical-prd"));
    assert!(driver.contains("unsafe file"));
    assert!(!worktree
        .path()
        .join(".claude/skills/exec-planning")
        .exists());
}

#[test]
fn planning_skill_never_replaces_a_user_owned_directory() {
    let worktree = tempdir();
    let directory = worktree.path().join(".agents/skills/exec-planning");
    std::fs::create_dir_all(&directory).unwrap();
    std::fs::write(directory.join("SKILL.md"), "my planning skill").unwrap();

    assert!(publish_planning_skill(worktree.path()).is_err());
    assert_eq!(
        std::fs::read_to_string(directory.join("SKILL.md")).unwrap(),
        "my planning skill"
    );
}

#[cfg(unix)]
#[test]
fn planning_driver_validates_the_native_run_local_layout() {
    let worktree = tempdir();
    std::fs::create_dir(worktree.path().join(".git")).unwrap();
    let planning = worktree
        .path()
        .join(".exec/goals/add-oauth/runs/run-1/planning");
    std::fs::create_dir_all(&planning).unwrap();
    std::fs::write(
        planning.join("request.md"),
        "# Planning request\n\nAdd OAuth.\n",
    )
    .unwrap();
    std::fs::write(
        planning.join("plan.md"),
        "# Plan: Add OAuth\n\n## Outcome\n\nAdd device flow for signed-in users.\n\n## Evidence\n\nThe existing authorization route is browser-only.\n\n## Steps\n\n1. Add the device grant. Proof: integration test.\n\n## Validation\n\n- Run the focused integration test.\n",
    )
    .unwrap();
    publish_planning_skill(worktree.path()).unwrap();
    let driver = worktree
        .path()
        .join(".agents/skills/exec-planning/planning-driver.py");

    let validate = Command::new("python3")
        .arg(&driver)
        .arg("validate")
        .current_dir(worktree.path())
        .env("EXEC_PLANNING_DIR", &planning)
        .env("EXEC_RUN_ID", "run-1")
        .output()
        .unwrap();
    assert!(validate.status.success(), "{validate:?}");

    let create = Command::new("python3")
        .arg(&driver)
        .args(["create", "technical-prd"])
        .current_dir(worktree.path())
        .env("EXEC_PLANNING_DIR", &planning)
        .env("EXEC_RUN_ID", "run-1")
        .output()
        .unwrap();
    assert!(create.status.success(), "{create:?}");
    assert!(planning.join("technical-prd.md").is_file());

    let incomplete = Command::new("python3")
        .arg(&driver)
        .arg("validate")
        .current_dir(worktree.path())
        .env("EXEC_PLANNING_DIR", &planning)
        .env("EXEC_RUN_ID", "run-1")
        .output()
        .unwrap();
    assert!(!incomplete.status.success());

    std::fs::write(
        planning.join("technical-prd.md"),
        "# Technical PRD: OAuth device flow\n\n## Decision\n\nUse the existing authorization service to issue a bounded device-code grant.\n\n## Current evidence\n\nThe browser-only route already owns signed-in account validation.\n\n## Verification\n\n- Exercise the focused grant integration test and the expired-code recovery case.\n",
    )
    .unwrap();
    let completed = Command::new("python3")
        .arg(&driver)
        .arg("validate")
        .current_dir(worktree.path())
        .env("EXEC_PLANNING_DIR", &planning)
        .env("EXEC_RUN_ID", "run-1")
        .output()
        .unwrap();
    assert!(completed.status.success(), "{completed:?}");

    use std::os::unix::fs::symlink;
    let goal = worktree.path().join(".exec/goals/add-oauth");
    let redirected = worktree.path().join(".exec/redirected-goal");
    std::fs::rename(&goal, &redirected).unwrap();
    symlink(&redirected, &goal).unwrap();
    let linked = Command::new("python3")
        .arg(&driver)
        .arg("init")
        .current_dir(worktree.path())
        .env("EXEC_PLANNING_DIR", &planning)
        .env("EXEC_RUN_ID", "run-1")
        .output()
        .unwrap();
    assert!(!linked.status.success());
}

#[test]
fn worker_skill_is_published_once_into_the_worker_worktree() {
    let worktree = tempdir();

    assert!(publish_worker_skill(worktree.path()));
    assert!(publish_worker_skill(worktree.path()));

    let skill = worktree.path().join(".agents/skills/exec-worker/SKILL.md");
    assert!(std::fs::read_to_string(skill)
        .unwrap()
        .contains("execctl delegate report --summary"));
    assert!(!worktree.path().join(".claude/skills/exec-worker").exists());
}

#[test]
fn worker_skill_uses_bare_status_for_the_capability_bound_worker() {
    let body = super::catalog::worker_skill().files[0].contents;

    assert!(body.contains("execctl delegate status\n"));
    assert!(!body.contains("execctl delegate status --worker <self>"));
}

#[test]
fn worker_skill_conflict_preserves_the_inline_protocol_fallback() {
    let worktree = tempdir();
    let directory = worktree.path().join(".agents/skills/exec-worker");
    std::fs::create_dir_all(&directory).unwrap();
    std::fs::write(directory.join("SKILL.md"), "my worker skill").unwrap();

    assert!(!publish_worker_skill(worktree.path()));
    assert_eq!(
        std::fs::read_to_string(directory.join("SKILL.md")).unwrap(),
        "my worker skill"
    );
}

#[test]
fn review_skill_never_replaces_a_user_owned_directory() {
    let worktree = tempdir();
    let directory = worktree.path().join(".agents/skills/exec-review");
    std::fs::create_dir_all(&directory).unwrap();
    std::fs::write(directory.join("SKILL.md"), "my review skill").unwrap();

    assert!(publish_review_skill(worktree.path()).is_err());
    assert_eq!(
        std::fs::read_to_string(directory.join("SKILL.md")).unwrap(),
        "my review skill"
    );
    assert!(!worktree.path().join(".claude/skills/exec-review").exists());
}

#[cfg(unix)]
#[test]
fn review_skill_refuses_a_symlinked_parent_inside_the_worktree() {
    use std::os::unix::fs::symlink;

    let worktree = tempdir();
    let target = tempdir();
    symlink(target.path(), worktree.path().join(".agents")).unwrap();

    assert!(publish_review_skill(worktree.path()).is_err());
    assert!(!target.path().join("skills/exec-review/SKILL.md").exists());
}

struct TempDir {
    path: PathBuf,
}

impl TempDir {
    fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.path);
    }
}

fn tempdir() -> TempDir {
    let path = std::env::temp_dir().join(format!("exec-skill-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&path).unwrap();
    TempDir { path }
}
