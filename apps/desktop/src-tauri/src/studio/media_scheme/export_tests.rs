use super::*;

#[test]
fn export_viewer_handle_route_serves_ranges_enforces_epoch_and_bounds_handles() {
    let pid = "cp_11111111-1111-1111-1111-111111111111";
    let handle_hex = "a".repeat(64);
    let uri = format!("exec-studio://{pid}/export/{handle_hex}.mp4");
    assert_eq!(
        request_target("console", &request(&uri, "GET")).unwrap(),
        SchemeTarget::Export {
            project: pid.into(),
            handle: handle_hex,
        }
    );
    assert_eq!(
        request_target("auth", &request(&uri, "GET")),
        Err(StatusCode::FORBIDDEN)
    );
    assert_eq!(
        request_target(
            "console",
            &request(&format!("exec-studio://{pid}/export/not_hex.mp4"), "GET")
        ),
        Err(StatusCode::FORBIDDEN)
    );

    let raw_dir = std::env::temp_dir().join(format!("studio-exp-serve-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&raw_dir).unwrap();
    let dir = raw_dir.canonicalize().unwrap();
    let mp4 = dir.join("out.mp4");
    std::fs::write(&mp4, b"0000ftypisom0123456789").unwrap();

    let reg = crate::studio::media_registry::MediaRegistry::new();
    let mut handles = Vec::new();
    for _ in 0..10 {
        handles.push(reg.register_export_handle(pid, 3, 3, &mp4).unwrap());
    }
    // Bounded at MAX_EXPORT_HANDLES (8): oldest 2 evicted, newest still valid.
    assert!(reg.resolve_export_handle(pid, &handles[0], 3).is_err());
    let latest = reg
        .resolve_export_handle(pid, handles.last().unwrap(), 3)
        .unwrap();
    let r206 = export_serve::build_export_range_response(&latest, 3, Some("bytes=4-7")).unwrap();
    assert_eq!(r206.status(), StatusCode::PARTIAL_CONTENT);
    assert_eq!(r206.body().as_slice(), b"ftyp");
    assert_eq!(
        export_serve::build_export_range_response(&latest, 4, None).unwrap_err(),
        StatusCode::FORBIDDEN
    );
    reg.clear();
    assert!(reg
        .resolve_export_handle(pid, handles.last().unwrap(), 3)
        .is_err());
    let _ = std::fs::remove_dir_all(&dir);
}

#[cfg(unix)]
#[test]
fn export_viewer_accepts_metadata_changes_but_rejects_content_and_path_changes() {
    use std::io::Write;
    use std::os::unix::fs::{MetadataExt, PermissionsExt};

    let dir = std::env::temp_dir().join(format!("studio-export-stamp-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir(&dir).unwrap();
    let root = dir.canonicalize().unwrap();
    let mp4 = root.join("out.mp4");
    let bytes = b"0000ftypisom0123456789";
    std::fs::write(&mp4, bytes).unwrap();
    let registry = crate::studio::media_registry::MediaRegistry::new();
    let project = "cp_22222222-2222-2222-2222-222222222222";
    let token = registry
        .register_export_handle(project, 3, 3, &mp4)
        .unwrap();
    let entry = registry.resolve_export_handle(project, &token, 3).unwrap();
    let original = std::fs::metadata(&mp4).unwrap();
    let mut permissions = original.permissions();
    permissions.set_mode(permissions.mode() ^ 0o100);
    std::fs::set_permissions(&mp4, permissions).unwrap();
    let changed = std::fs::metadata(&mp4).unwrap();
    assert_ne!(
        (original.ctime(), original.ctime_nsec()),
        (changed.ctime(), changed.ctime_nsec())
    );
    assert_eq!(
        (original.mtime(), original.mtime_nsec()),
        (changed.mtime(), changed.mtime_nsec())
    );
    assert_eq!(entry.read(3, 4, 4).unwrap(), b"ftyp");

    let replacement = root.join("replacement.mp4");
    std::fs::write(&replacement, bytes).unwrap();
    std::fs::rename(&replacement, &mp4).unwrap();
    assert!(entry.read(3, 4, 4).is_err());

    let token = registry
        .register_export_handle(project, 3, 3, &mp4)
        .unwrap();
    let entry = registry.resolve_export_handle(project, &token, 3).unwrap();
    let mut file = std::fs::OpenOptions::new().write(true).open(&mp4).unwrap();
    file.write_all(b"1000").unwrap();
    file.set_modified(std::time::UNIX_EPOCH + std::time::Duration::from_secs(1))
        .unwrap();
    assert_eq!(file.metadata().unwrap().len(), bytes.len() as u64);
    assert!(entry.read(3, 4, 4).is_err());

    let token = registry
        .register_export_handle(project, 3, 3, &mp4)
        .unwrap();
    let entry = registry.resolve_export_handle(project, &token, 3).unwrap();
    file.set_len(bytes.len() as u64 + 1).unwrap();
    assert!(entry.read(3, 4, 4).is_err());
    std::fs::remove_dir_all(dir).unwrap();
}
