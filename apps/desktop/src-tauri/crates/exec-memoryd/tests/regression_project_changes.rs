//! Only the selected worktree's notes appear in its Git changes.
use std::{path::Path, process::Command};

fn git(root: &Path, args: &[&str]) -> String {
    let output = Command::new("git")
        .arg("-C")
        .arg(root)
        .args(args)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8(output.stdout).unwrap()
}
fn note(root: &Path, name: &str) {
    let lane = root.join(".exec/memory");
    std::fs::create_dir_all(&lane).unwrap();
    std::fs::write(lane.join(name), "fixture note").unwrap();
    std::fs::write(lane.join(".exec-memory-temporary"), "ignore").unwrap();
    std::fs::create_dir_all(root.join(".exec/reviews")).unwrap();
    std::fs::write(root.join(".exec/reviews/probe.md"), "ignore").unwrap();
}
#[test]
fn project_notes_are_visible_and_runtime_artifacts_stay_ignored() {
    let temporary = tempfile::tempdir().unwrap();
    let primary = temporary.path().join("primary");
    let worktree = temporary.path().join("branch");
    std::fs::create_dir(&primary).unwrap();
    git(&primary, &["init", "--quiet"]);
    std::fs::write(
        primary.join(".gitignore"),
        include_str!("../../../../../../.gitignore"),
    )
    .unwrap();
    git(&primary, &["add", ".gitignore"]);
    git(
        &primary,
        &[
            "-c",
            "user.name=Fixture",
            "-c",
            "user.email=fixture@example.test",
            "commit",
            "--quiet",
            "-m",
            "fixture",
        ],
    );
    git(
        &primary,
        &[
            "worktree",
            "add",
            "--quiet",
            "-b",
            "memory-fixture",
            worktree.to_str().unwrap(),
        ],
    );
    note(&primary, "primary.md");
    note(&worktree, "branch.md");
    let primary_changes = git(
        &primary,
        &["status", "--porcelain", "--untracked-files=all"],
    );
    let branch_changes = git(
        &worktree,
        &["status", "--porcelain", "--untracked-files=all"],
    );
    assert_eq!(primary_changes.trim(), "?? .exec/memory/primary.md");
    assert_eq!(branch_changes.trim(), "?? .exec/memory/branch.md");
}
