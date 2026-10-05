//! Withdrawal of the retired `exec-review` worktree skill.

use super::catalog::MANAGED_MARKER;
use super::publish::withdraw_retired_worktree_skills;
use super::publish_reviewer_guide;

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
