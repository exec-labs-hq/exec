use super::TaskService;

#[test]
fn model_discovery_refuses_symlinked_sibling_without_changing_its_permissions() {
    use std::os::unix::fs::{symlink, PermissionsExt};

    let temporary = tempfile::tempdir().unwrap();
    let service = TaskService::new(temporary.path().join("work_scopes")).unwrap();
    let sibling = temporary.path().join("unrelated");
    std::fs::create_dir(&sibling).unwrap();
    std::fs::set_permissions(&sibling, std::fs::Permissions::from_mode(0o755)).unwrap();
    let discovery = temporary.path().join("model-discovery");
    symlink(&sibling, &discovery).unwrap();

    let result = service.model_discovery_directory();

    assert_eq!(
        sibling.metadata().unwrap().permissions().mode() & 0o777,
        0o755
    );
    assert!(result.is_err());
    assert!(discovery.symlink_metadata().unwrap().is_symlink());
}

#[test]
fn model_discovery_is_private_and_allows_concurrent_creation() {
    use std::os::unix::fs::PermissionsExt;

    let temporary = tempfile::tempdir().unwrap();
    let service = TaskService::new(temporary.path().join("work_scopes")).unwrap();
    let barrier = std::sync::Barrier::new(4);
    std::thread::scope(|scope| {
        let calls: Vec<_> = (0..4)
            .map(|_| {
                scope.spawn(|| {
                    barrier.wait();
                    service.model_discovery_directory()
                })
            })
            .collect();
        for call in calls {
            let directory = call.join().unwrap().unwrap();
            assert_eq!(
                directory,
                temporary
                    .path()
                    .canonicalize()
                    .unwrap()
                    .join("model-discovery")
            );
            assert_eq!(
                directory.metadata().unwrap().permissions().mode() & 0o777,
                0o700
            );
        }
    });
}
