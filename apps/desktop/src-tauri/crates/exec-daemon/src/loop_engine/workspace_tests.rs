//! The Git half of a start against real repositories in a temporary folder.

use std::path::{Path, PathBuf};
use std::process::Command;

use exec_domain::loops::failure::PauseCode;
use exec_domain::sessions::effects::{Reservation, WorktreeCheck};
use exec_domain::sessions::worker::CancelToken;

use super::{create_worktree, resolve_base, verify_worktree};

fn run(directory: &Path, args: &[&str]) -> String {
    let output = Command::new("git")
        .args(args)
        .current_dir(directory)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "git {args:?}: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8_lossy(&output.stdout).trim().to_string()
}

struct Repo {
    _root: tempfile::TempDir,
    origin: PathBuf,
    clone: PathBuf,
    work: PathBuf,
}

fn repo() -> Repo {
    let root = tempfile::tempdir().unwrap();
    let origin = root.path().join("origin");
    let clone = root.path().join("clone");
    std::fs::create_dir_all(&origin).unwrap();
    run(&origin, &["init", "-q", "-b", "main"]);
    for (key, value) in [("user.email", "a@example.test"), ("user.name", "A")] {
        run(&origin, &["config", key, value]);
    }
    std::fs::write(origin.join("a.txt"), "one").unwrap();
    run(&origin, &["add", "."]);
    run(&origin, &["commit", "-q", "-m", "one"]);
    run(
        root.path(),
        &[
            "clone",
            "-q",
            origin.to_str().unwrap(),
            clone.to_str().unwrap(),
        ],
    );
    for (key, value) in [("user.email", "a@example.test"), ("user.name", "A")] {
        run(&clone, &["config", key, value]);
    }
    let work = root.path().join("work");
    Repo {
        origin,
        clone,
        work,
        _root: root,
    }
}

fn reservation(repo: &Repo) -> Reservation {
    Reservation {
        path: repo.work.join("lab123").to_string_lossy().into_owned(),
        branch: "lab123".into(),
    }
}

#[test]
fn the_base_is_the_fetched_default_branch_not_a_stale_local_one() {
    let repo = repo();
    std::fs::write(repo.origin.join("a.txt"), "two").unwrap();
    run(&repo.origin, &["commit", "-q", "-am", "two"]);
    let newest = run(&repo.origin, &["rev-parse", "HEAD"]);
    let base = resolve_base(&repo.clone, "main", &CancelToken::default()).unwrap();
    assert_eq!(base.sha, newest, "a fetch happens first");
}

#[test]
fn the_remote_default_wins_over_a_stale_saved_one() {
    let repo = repo();
    let main = run(&repo.clone, &["rev-parse", "origin/main"]);
    assert_eq!(
        resolve_base(&repo.clone, "stale-name", &CancelToken::default())
            .unwrap()
            .sha,
        main
    );
}

#[test]
fn an_unreachable_remote_falls_back_to_the_local_branch() {
    let repo = repo();
    run(
        &repo.clone,
        &["remote", "set-url", "origin", "/definitely/not/here"],
    );
    let local = run(&repo.clone, &["rev-parse", "HEAD"]);
    assert_eq!(
        resolve_base(&repo.clone, "main", &CancelToken::default())
            .unwrap()
            .sha,
        local
    );
}

#[test]
fn a_missing_branch_is_named_when_no_remote_default_is_recorded() {
    let repo = repo();
    run(&repo.clone, &["remote", "set-head", "origin", "-d"]);
    let missing = resolve_base(&repo.clone, "nope", &CancelToken::default()).unwrap_err();
    assert_eq!(missing.code, PauseCode::BaseBranchMissing);
}

#[test]
fn a_bad_saved_branch_is_refused_before_git_fetches() {
    // A fresh repository isolates validation from a prior fetch, which can
    // recreate origin/HEAD on newer Git versions and legitimately override
    // the saved branch with the remote default.
    let repo = repo();
    run(&repo.clone, &["remote", "set-head", "origin", "-d"]);
    let hostile =
        resolve_base(&repo.clone, "--upload-pack=evil", &CancelToken::default()).unwrap_err();
    assert_eq!(hostile.code, PauseCode::BaseBranchMissing);
    let remote_head = Command::new("git")
        .args(["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"])
        .current_dir(&repo.clone)
        .output()
        .unwrap();
    assert!(
        !remote_head.status.success(),
        "validation must precede fetch"
    );
}

#[test]
fn a_work_tree_is_made_once_adopted_after_a_crash_and_never_made_twice() {
    let repo = repo();
    let cancel = CancelToken::default();
    let base = resolve_base(&repo.clone, "main", &cancel).unwrap().sha;
    let reservation = reservation(&repo);
    assert_eq!(
        verify_worktree(&repo.clone, &reservation, &base, &cancel),
        WorktreeCheck::Create
    );
    create_worktree(&repo.clone, &reservation, &base, &cancel).unwrap();
    assert!(Path::new(&reservation.path).join("a.txt").is_file());
    assert_eq!(
        verify_worktree(&repo.clone, &reservation, &base, &cancel),
        WorktreeCheck::Adopt
    );
    assert!(
        create_worktree(&repo.clone, &reservation, &base, &cancel).is_err(),
        "git refuses a second one"
    );
}

#[test]
fn a_look_alike_is_preserved_never_adopted() {
    let repo = repo();
    let cancel = CancelToken::default();
    let base = resolve_base(&repo.clone, "main", &cancel).unwrap().sha;
    let reservation = reservation(&repo);
    // A plain folder at the path is not a work tree of this repository.
    std::fs::create_dir_all(&reservation.path).unwrap();
    assert_eq!(
        verify_worktree(&repo.clone, &reservation, &base, &cancel),
        WorktreeCheck::Preserve
    );
    std::fs::remove_dir_all(&reservation.path).unwrap();
    // A branch with no folder is a half-made work tree.
    run(&repo.clone, &["branch", "lab123"]);
    assert_eq!(
        verify_worktree(&repo.clone, &reservation, &base, &cancel),
        WorktreeCheck::Preserve
    );
}

#[test]
fn a_work_tree_on_the_wrong_branch_is_preserved() {
    let repo = repo();
    let cancel = CancelToken::default();
    let base = resolve_base(&repo.clone, "main", &cancel).unwrap().sha;
    let reservation = reservation(&repo);
    create_worktree(&repo.clone, &reservation, &base, &cancel).unwrap();
    run(
        Path::new(&reservation.path),
        &["checkout", "-q", "-b", "someone-elses"],
    );
    assert_eq!(
        verify_worktree(&repo.clone, &reservation, &base, &cancel),
        WorktreeCheck::Preserve
    );
}
