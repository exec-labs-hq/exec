use super::*;
use tempfile::tempdir;

#[test]
fn test_is_opaque_project_scope() {
    assert!(is_opaque_project_scope("proj_12345678abcdef01"));
    assert!(is_opaque_project_scope("proj_abcd1234"));
    assert!(!is_opaque_project_scope("/Users/me/code"));
    assert!(!is_opaque_project_scope("proj_"));
    assert!(!is_opaque_project_scope(""));
    assert!(!is_opaque_project_scope("proj_xyz_invalid"));
}

#[test]
fn test_non_git_path_resolves_to_none() {
    let tmp = tempdir().unwrap();
    assert_eq!(resolve_memory_scope(tmp.path().to_str().unwrap()), None);
}

#[test]
fn test_primary_repo_and_worktrees_resolve_to_same_scope() {
    let tmp = tempdir().unwrap();
    let main_repo = tmp.path().join("main-repo");
    let git_dir = main_repo.join(".git");
    fs::create_dir_all(&git_dir).unwrap();

    let wt1 = tmp.path().join("worktree-feature-1");
    let wt2 = tmp.path().join("worktree-feature-2");
    fs::create_dir_all(&wt1).unwrap();
    fs::create_dir_all(&wt2).unwrap();

    // Create git worktrees metadata in main-repo
    let wt1_meta = git_dir.join("worktrees").join("wt1");
    let wt2_meta = git_dir.join("worktrees").join("wt2");
    fs::create_dir_all(&wt1_meta).unwrap();
    fs::create_dir_all(&wt2_meta).unwrap();

    fs::write(wt1_meta.join("commondir"), "../..\n").unwrap();
    fs::write(wt2_meta.join("commondir"), "../..\n").unwrap();

    // Worktree .git files
    fs::write(
        wt1.join(".git"),
        format!("gitdir: {}\n", wt1_meta.to_str().unwrap()),
    )
    .unwrap();
    fs::write(
        wt2.join(".git"),
        format!("gitdir: {}\n", wt2_meta.to_str().unwrap()),
    )
    .unwrap();

    let scope_main = resolve_memory_scope(main_repo.to_str().unwrap()).unwrap();
    let scope_wt1 = resolve_memory_scope(wt1.to_str().unwrap()).unwrap();
    let scope_wt2 = resolve_memory_scope(wt2.to_str().unwrap()).unwrap();

    assert!(scope_main.starts_with("proj_"));
    assert_eq!(
        scope_main, scope_wt1,
        "Worktree 1 must match main repo scope"
    );
    assert_eq!(
        scope_main, scope_wt2,
        "Worktree 2 must match main repo scope"
    );

    // Subdirectory in worktree also resolves to same scope
    let sub_dir = wt1.join("src").join("components");
    fs::create_dir_all(&sub_dir).unwrap();
    let scope_sub = resolve_memory_scope(sub_dir.to_str().unwrap()).unwrap();
    assert_eq!(
        scope_main, scope_sub,
        "Subdirectory must match main repo scope"
    );
}

#[test]
fn clones_share_origin_but_retain_distinct_checkout_roots() {
    let tmp = tempdir().unwrap();
    let a = tmp.path().join("one");
    let b = tmp.path().join("two");
    for (path, remote) in [
        (&a, "git@EXAMPLE.com:team/Repo.git"),
        (&b, "https://example.com/team/Repo/"),
    ] {
        fs::create_dir_all(path.join(".git")).unwrap();
        fs::write(
            path.join(".git/config"),
            format!("[remote \"origin\"]\n url = {remote}\n"),
        )
        .unwrap();
    }
    let id = resolve_memory_scope(a.to_str().unwrap()).unwrap();
    assert_eq!(Some(id.clone()), resolve_memory_scope(b.to_str().unwrap()));
    assert_ne!(checkout_root_for_path(&a), checkout_root_for_path(&b));
    fs::write(
        b.join(".git/config"),
        "[remote \"origin\"]\nurl=https://example.com/other/Repo.git\n",
    )
    .unwrap();
    assert!(validated_checkout(&id, &b).is_none());
}
