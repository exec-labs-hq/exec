//! Withdrawal of the retired `exec-review` and `exec-planning` worktree skills.

use super::catalog::MANAGED_MARKER;
use super::publish::withdraw_retired_worktree_skills;
use super::{publish_planner_guide, publish_reviewer_guide};

fn retired_directory(worktree: &std::path::Path, root: &str) -> std::path::PathBuf {
    worktree.join(root).join("skills/exec-review")
}

#[test]
fn publishing_the_reviewer_guide_withdraws_a_managed_retired_review_skill() {
    let worktree = tempfile::tempdir().unwrap();
    for root in [".agents", ".claude"] {
        let directory = retired_directory(worktree.path(), root);
        std::fs::create_dir_all(&directory).unwrap();
        std::fs::write(directory.join(MANAGED_MARKER), "").unwrap();
        std::fs::write(directory.join("SKILL.md"), "old").unwrap();
    }

    publish_reviewer_guide(worktree.path()).unwrap();

    for root in [".agents", ".claude"] {
        assert!(!retired_directory(worktree.path(), root).exists());
        assert!(worktree
            .path()
            .join(root)
            .join("skills/exec-reviewer-guide/SKILL.md")
            .is_file());
    }
}

#[test]
fn a_user_owned_retired_review_directory_is_left_alone() {
    let worktree = tempfile::tempdir().unwrap();
    let directory = retired_directory(worktree.path(), ".agents");
    std::fs::create_dir_all(&directory).unwrap();
    std::fs::write(directory.join("SKILL.md"), "mine").unwrap();

    publish_reviewer_guide(worktree.path()).unwrap();

    assert_eq!(
        std::fs::read_to_string(directory.join("SKILL.md")).unwrap(),
        "mine"
    );
}

#[test]
fn withdrawal_creates_no_directories_in_a_clean_worktree() {
    let worktree = tempfile::tempdir().unwrap();
    withdraw_retired_worktree_skills(worktree.path());
    assert!(!worktree.path().join(".agents").exists());
    assert!(!worktree.path().join(".claude").exists());
}

#[test]
fn publishing_the_planner_guide_withdraws_a_managed_retired_planning_skill() {
    let worktree = tempfile::tempdir().unwrap();
    let retired = worktree.path().join(".agents/skills/exec-planning");
    std::fs::create_dir_all(&retired).unwrap();
    std::fs::write(retired.join(MANAGED_MARKER), "").unwrap();
    let mine = worktree.path().join(".claude/skills/exec-planning");
    std::fs::create_dir_all(&mine).unwrap();
    std::fs::write(mine.join("SKILL.md"), "mine").unwrap();

    publish_planner_guide(worktree.path()).unwrap();

    assert!(!retired.exists());
    assert!(
        mine.join("SKILL.md").is_file(),
        "a user-owned directory stays"
    );
    assert!(worktree
        .path()
        .join(".agents/skills/exec-planner-guide/planning-driver.py")
        .is_file());
}
