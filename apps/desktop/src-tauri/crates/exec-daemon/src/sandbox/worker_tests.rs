use super::*;
use crate::sandbox::tests::{fixture_repository, sandbox_tempdir};

#[test]
fn worker_checkout_inherits_parent_work_from_a_separate_checkout() {
    let fixture = sandbox_tempdir();
    let (repository, base) = fixture_repository(fixture.path());
    let parent = fixture.path().join("scratch/parent/workspace");
    let child = fixture.path().join("scratch/child/workspace");
    super::super::workspace::materialize_isolated_clone(
        &repository,
        &parent,
        "parent",
        &base,
        &CancelToken::default(),
    )
    .unwrap();
    std::fs::remove_file(parent.join("README.md")).unwrap();
    std::fs::write(parent.join("worker-task.txt"), b"ordinary checked work").unwrap();
    std::fs::write(parent.join(".mcp.json"), b"parent tool settings").unwrap();
    prepare_from_parent(&parent, &child).unwrap();
    assert!(verify_isolated_clone(&child, WORKER_BRANCH, &base));
    assert_eq!(
        std::fs::read(child.join("worker-task.txt")).unwrap(),
        b"ordinary checked work"
    );
    assert!(!child.join("README.md").exists());
    assert!(!child.join(".mcp.json").exists());
    std::fs::write(child.join("worker-task.txt"), b"child changes").unwrap();
    assert_eq!(
        std::fs::read(parent.join("worker-task.txt")).unwrap(),
        b"ordinary checked work"
    );
    prepare_from_parent(&parent, &child).unwrap();
    assert_eq!(
        std::fs::read(child.join("worker-task.txt")).unwrap(),
        b"child changes"
    );
}
