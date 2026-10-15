//! Run against the retained pre-fix baseline before integrating the candidate.
use super::*;

#[test]
fn repeated_checked_reads_return_the_same_admitted_bytes() {
    let root = std::env::temp_dir().join(format!("exec-studio-file-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir(&root).unwrap();
    let root = root.canonicalize().unwrap();
    let token = uuid::Uuid::new_v4().to_string();
    std::fs::write(root.join("lease"), token.as_bytes()).unwrap();
    let lease = CheckedFile::open(&root, Path::new("lease"), 128 * 1024 * 1024, Some(36)).unwrap();
    assert_eq!(lease.read(36).unwrap(), token.as_bytes());
    assert_eq!(lease.read(36).unwrap(), token.as_bytes());
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn strict_read_refusal_still_allows_only_owned_same_inode_cleanup() {
    let root = std::env::temp_dir().join(format!("studio-owned-cleanup-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir(&root).unwrap();
    let root = root.canonicalize().unwrap();
    let name = uuid::Uuid::new_v4().to_string();
    std::fs::write(root.join(&name), b"abc").unwrap();
    let checked = CheckedFile::open(&root, Path::new(&name), 3, Some(3)).unwrap();
    std::fs::write(root.join(&name), b"abcdef").unwrap();
    assert!(checked.read(3).is_err());
    let removed = checked.remove_owned().is_ok();
    // Exact fixture cleanup precedes the baseline RED assertion.
    if root.join(&name).exists() {
        std::fs::remove_file(root.join(&name)).unwrap();
    }
    std::fs::remove_dir_all(root).unwrap();
    assert!(
        removed,
        "owned-inode cleanup must remain possible after strict size/stamp refusal"
    );
}

#[test]
fn cleanup_preserves_foreign_inode_and_replaced_ancestor() {
    let root =
        std::env::temp_dir().join(format!("studio-foreign-cleanup-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir(&root).unwrap();
    let root = root.canonicalize().unwrap();
    let dir = root.join("bound");
    std::fs::create_dir(&dir).unwrap();
    std::fs::write(dir.join("file"), b"abc").unwrap();
    let admitted = CheckedFile::open(&dir, Path::new("file"), 3, Some(3)).unwrap();
    std::fs::rename(&dir, root.join("old")).unwrap();
    std::fs::create_dir(&dir).unwrap();
    std::fs::write(dir.join("file"), b"foreign").unwrap();
    assert!(admitted.read(3).is_err());
    assert!(admitted.remove_owned().is_err());
    assert_eq!(std::fs::read(dir.join("file")).unwrap(), b"foreign");
    std::fs::remove_dir_all(root).unwrap();
}
