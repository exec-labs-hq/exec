use super::resolver::MAX_POINTER_BYTES;
use super::*;
use std::fs;
use std::path::PathBuf;

fn temp_dir(name: &str) -> PathBuf {
    let base = std::env::temp_dir().join(format!(
        "exec-agent-sessions-{}-{}",
        name,
        uuid::Uuid::new_v4().simple()
    ));
    fs::create_dir_all(&base).expect("temp dir");
    base
}

#[test]
fn ordinary_repository_resolves_to_its_git_directory() {
    let root = temp_dir("plain");
    fs::create_dir_all(root.join(".git")).expect("git dir");
    fs::create_dir_all(root.join("src/nested")).expect("nested");

    let from_root = resolve_identity(&root).expect("identity at root");
    let from_nested = resolve_identity(&root.join("src/nested")).expect("identity nested");
    assert_eq!(from_root, from_nested);

    let _ = fs::remove_dir_all(&root);
}

#[test]
fn linked_worktree_shares_identity_with_its_main_checkout() {
    let main = temp_dir("main");
    let git_dir = main.join(".git");
    fs::create_dir_all(git_dir.join("worktrees/feature")).expect("worktree metadata");

    let linked = temp_dir("linked");
    fs::write(
        linked.join(".git"),
        format!("gitdir: {}\n", git_dir.join("worktrees/feature").display()),
    )
    .expect("gitdir file");
    fs::write(git_dir.join("worktrees/feature/commondir"), "../..\n").expect("commondir");

    let main_identity = resolve_identity(&main).expect("main identity");
    let linked_identity = resolve_identity(&linked).expect("linked identity");
    assert_eq!(main_identity, linked_identity);

    let _ = fs::remove_dir_all(&main);
    let _ = fs::remove_dir_all(&linked);
}

#[test]
fn cache_reresolves_a_linked_worktree_when_its_common_dir_changes() {
    let first_main = temp_dir("first-main");
    let linked_git_dir = first_main.join(".git/worktrees/feature");
    fs::create_dir_all(&linked_git_dir).expect("first worktree metadata");

    let second_main = temp_dir("second-main");
    fs::create_dir_all(second_main.join(".git")).expect("second git dir");

    let linked = temp_dir("linked-repointed");
    fs::write(
        linked.join(".git"),
        format!("gitdir: {}\n", linked_git_dir.display()),
    )
    .expect("gitdir file");
    fs::write(linked_git_dir.join("commondir"), "../..\n").expect("first commondir");

    let cache = IdentityCache::new();
    let before = cache.identity(&linked).expect("first linked identity");
    assert_eq!(
        before,
        resolve_identity(&first_main).expect("first main identity")
    );

    // `linked/.git` remains untouched. Only the nested dependency changes,
    // which is why linked worktrees must be re-resolved instead of cached
    // from the outer pointer's fingerprint.
    fs::write(
        linked_git_dir.join("commondir"),
        format!("{}\n", second_main.join(".git").display()),
    )
    .expect("second commondir");

    let after = cache.identity(&linked).expect("second linked identity");
    assert_eq!(
        after,
        resolve_identity(&second_main).expect("second main identity")
    );
    assert_ne!(before, after);

    let _ = fs::remove_dir_all(&first_main);
    let _ = fs::remove_dir_all(&second_main);
    let _ = fs::remove_dir_all(&linked);
}

#[test]
fn unrelated_repositories_with_the_same_name_stay_distinct() {
    let first = temp_dir("same-name");
    let second = temp_dir("same-name");
    fs::create_dir_all(first.join("vox/.git")).expect("first git");
    fs::create_dir_all(second.join("vox/.git")).expect("second git");

    let left = resolve_identity(&first.join("vox")).expect("left");
    let right = resolve_identity(&second.join("vox")).expect("right");
    assert_ne!(left, right);

    let _ = fs::remove_dir_all(&first);
    let _ = fs::remove_dir_all(&second);
}

#[test]
fn a_directory_outside_any_repository_has_no_identity() {
    let root = temp_dir("bare");
    assert!(resolve_identity(&root).is_none());
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn cache_reresolves_after_the_directory_is_replaced() {
    let root = temp_dir("recreated");
    let work = root.join("work");
    fs::create_dir_all(work.join(".git")).expect("git dir");
    let cache = IdentityCache::new();
    let first = cache.identity(&work).expect("first identity");

    fs::remove_dir_all(&work).expect("remove");
    fs::create_dir_all(work.join(".git")).expect("recreate");
    let second = cache.identity(&work).expect("second identity");

    // The path is the same and the memo has an entry for it, so a cache
    // that trusted the path alone would have returned the old inode here.
    assert_ne!(first, second);
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn pointer_files_larger_than_the_bound_are_refused() {
    let root = temp_dir("huge-pointer");
    let work = root.join("work");
    fs::create_dir_all(&work).expect("work");
    fs::write(work.join(".git"), "x".repeat(MAX_POINTER_BYTES + 1)).expect("pointer");
    assert!(resolve_identity(&work).is_none());
    let _ = fs::remove_dir_all(&root);
}
