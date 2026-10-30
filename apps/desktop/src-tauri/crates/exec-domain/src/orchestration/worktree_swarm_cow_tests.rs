use std::fs;
use std::os::unix::fs::symlink;
use std::path::Path;

use super::worktree_swarm::{copy_tree, cow_clone_tree};

fn write(path: &Path, text: &str) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, text).unwrap();
}

fn read(path: &Path) -> String {
    fs::read_to_string(path).unwrap()
}

#[test]
fn a_tree_is_cloned_with_its_files_and_nested_directories() {
    let temp = tempfile::tempdir().unwrap();
    let (src, dst) = (temp.path().join("src"), temp.path().join("out/dst"));
    write(&src.join("a.txt"), "a");
    write(&src.join("deep/er/b.txt"), "b");
    fs::create_dir_all(src.join("empty")).unwrap();

    cow_clone_tree(&src, &dst).unwrap();

    assert_eq!(read(&dst.join("a.txt")), "a");
    assert_eq!(read(&dst.join("deep/er/b.txt")), "b");
    assert!(dst.join("empty").is_dir());
}

#[test]
fn a_clone_never_overwrites_and_can_be_repeated() {
    let temp = tempfile::tempdir().unwrap();
    let (src, dst) = (temp.path().join("src"), temp.path().join("dst"));
    write(&src.join("kept.txt"), "from the parent");
    write(&src.join("new.txt"), "new");
    write(&dst.join("kept.txt"), "already here");

    cow_clone_tree(&src, &dst).unwrap();
    cow_clone_tree(&src, &dst).unwrap();

    assert_eq!(read(&dst.join("kept.txt")), "already here");
    assert_eq!(read(&dst.join("new.txt")), "new");
}

#[test]
fn copying_gives_the_same_tree_as_cloning() {
    let temp = tempfile::tempdir().unwrap();
    let src = temp.path().join("src");
    write(&src.join("a/b.txt"), "b");
    symlink("b.txt", src.join("a/link")).unwrap();
    let (cloned, copied) = (temp.path().join("cloned"), temp.path().join("copied"));

    cow_clone_tree(&src, &cloned).unwrap();
    copy_tree(&src, &copied).unwrap();

    for root in [&cloned, &copied] {
        assert_eq!(read(&root.join("a/b.txt")), "b");
        assert_eq!(read(&root.join("a/link")), "b");
    }
}

#[test]
fn a_clone_shares_no_later_writes() {
    let temp = tempfile::tempdir().unwrap();
    let (src, dst) = (temp.path().join("src"), temp.path().join("dst"));
    write(&src.join("f.txt"), "before");
    cow_clone_tree(&src, &dst).unwrap();

    write(&dst.join("f.txt"), "child edit");

    assert_eq!(read(&src.join("f.txt")), "before");
}

#[test]
fn only_symlinks_that_stay_inside_the_tree_are_carried() {
    let temp = tempfile::tempdir().unwrap();
    let (src, dst) = (temp.path().join("src"), temp.path().join("dst"));
    write(&src.join("pkg/real.js"), "x");
    write(&temp.path().join("secret.txt"), "secret");
    symlink("pkg/real.js", src.join("inside")).unwrap();
    symlink("real.js", src.join("pkg/sibling")).unwrap();
    symlink("../secret.txt", src.join("escapes")).unwrap();
    symlink("pkg/../../secret.txt", src.join("climbs")).unwrap();
    symlink(temp.path().join("secret.txt"), src.join("absolute")).unwrap();

    copy_tree(&src, &dst).unwrap();

    let carried = |name: &str| fs::symlink_metadata(dst.join(name)).is_ok();
    assert!(carried("inside") && carried("pkg/sibling"));
    assert!(!carried("escapes") && !carried("climbs") && !carried("absolute"));
    assert_eq!(read(&dst.join("inside")), "x");
}

#[test]
fn a_symlink_cannot_be_the_root_of_a_clone() {
    let temp = tempfile::tempdir().unwrap();
    write(&temp.path().join("real/f.txt"), "x");
    symlink(temp.path().join("real"), temp.path().join("link")).unwrap();

    let error = cow_clone_tree(&temp.path().join("link"), &temp.path().join("dst")).unwrap_err();

    assert_eq!(error.kind(), std::io::ErrorKind::InvalidInput);
    assert!(!temp.path().join("dst").exists());
}

#[test]
fn a_tree_nested_beyond_the_bound_is_refused() {
    let temp = tempfile::tempdir().unwrap();
    let mut deep = temp.path().join("src");
    for _ in 0..40 {
        deep.push("d");
    }
    fs::create_dir_all(&deep).unwrap();

    let error = copy_tree(&temp.path().join("src"), &temp.path().join("dst")).unwrap_err();

    assert_eq!(error.kind(), std::io::ErrorKind::InvalidInput);
}
