use super::*;

fn fixture() -> tempfile::TempDir {
    let root = tempfile::tempdir().unwrap();
    for directory in [
        "docs",
        "src",
        ".exec/reviews",
        ".exec/plans/auth",
        ".exec/design/demo",
        ".exec/editor/demo-video",
        "canvases/demo",
        "editor/demo-video",
        "artifacts/demo",
        ".agents",
        ".git",
        "node_modules/dependency",
        "target/debug",
    ] {
        std::fs::create_dir_all(root.path().join(directory)).unwrap();
    }
    for file in [
        "README.md",
        "AGENTS.md",
        "package.json",
        "docs/guide.md",
        "src/internal.ts",
        ".exec/reviews/report.md",
        ".exec/plans/auth/plan.md",
        ".exec/design/demo/wiring.json",
        ".exec/editor/demo-video/wiring.json",
        ".exec/editor/demo-video/generations.md",
        "canvases/demo/canvas.json",
        "artifacts/demo/artifact.json",
        ".agents/instructions.md",
        ".git/config",
        "node_modules/dependency/README.md",
        "target/debug/build.json",
    ] {
        std::fs::write(root.path().join(file), "{}").unwrap();
    }
    root
}

#[test]
fn library_catalog_lists_markdown_exec_important_and_manifest_files() {
    let root = fixture();
    let result = list_library_files(root.path()).unwrap();
    let paths: Vec<_> = result
        .files
        .iter()
        .map(|file| file.relative_path.as_str())
        .collect();
    assert_eq!(
        paths,
        [
            ".exec/plans/auth/plan.md",
            ".exec/reviews/report.md",
            "AGENTS.md",
            "README.md",
            "artifacts/demo/artifact.json",
            "canvases/demo/canvas.json",
            "docs/guide.md",
            "package.json",
        ]
    );
    assert!(!result.truncated);
    assert!(!result.unavailable);
    assert!(result.files.iter().all(|file| file.updated_at > 0));
}

#[test]
fn library_catalog_reports_entry_file_byte_depth_and_time_limits() {
    let root = fixture();
    assert_eq!(MAX_FILES, 500);
    assert_eq!(MAX_DEPTH, 4);
    let limited = scan(root.path(), 1, MAX_ENTRIES, MAX_RESPONSE_BYTES, SCAN_TIME).unwrap();
    assert_eq!(limited.files.len(), 1);
    assert!(limited.truncated);
    assert!(
        scan(root.path(), MAX_FILES, 1, MAX_RESPONSE_BYTES, SCAN_TIME)
            .unwrap()
            .truncated
    );
    let byte_limited = scan(root.path(), MAX_FILES, MAX_ENTRIES, 220, SCAN_TIME).unwrap();
    assert!(byte_limited.files.len() <= 2);
    assert!(byte_limited.truncated);
    assert!(
        scan(
            root.path(),
            MAX_FILES,
            MAX_ENTRIES,
            MAX_RESPONSE_BYTES,
            Duration::ZERO
        )
        .unwrap()
        .truncated
    );
    let deep = root.path().join("a/b/c/d/e/f");
    std::fs::create_dir_all(&deep).unwrap();
    std::fs::write(deep.join("deep.md"), "# Deep").unwrap();
    let depth_result = list_library_files(root.path()).unwrap();
    assert!(depth_result.truncated);
    assert!(depth_result
        .files
        .iter()
        .all(|file| !file.relative_path.ends_with("deep.md")));
}

#[cfg(unix)]
#[test]
fn library_catalog_never_follows_file_or_directory_symlinks() {
    let root = fixture();
    let outside = tempfile::tempdir().unwrap();
    std::fs::write(outside.path().join("secret.md"), "private").unwrap();
    std::os::unix::fs::symlink(outside.path(), root.path().join("linked-directory")).unwrap();
    std::os::unix::fs::symlink(
        outside.path().join("secret.md"),
        root.path().join("linked.md"),
    )
    .unwrap();
    let result = list_library_files(root.path()).unwrap();
    assert!(result
        .files
        .iter()
        .all(|file| !file.relative_path.contains("linked")));
    assert!(!result.unavailable);
}

#[cfg(unix)]
#[test]
fn library_catalog_keeps_backslashes_as_literal_filename_characters() {
    let root = tempfile::tempdir().unwrap();
    std::fs::write(root.path().join("docs\\guide.md"), "# Guide").unwrap();
    let result = list_library_files(root.path()).unwrap();
    assert_eq!(result.files[0].relative_path, "docs\\guide.md");
}

#[test]
fn library_root_requires_exact_owned_repository_and_active_thread() {
    let root = fixture();
    let store = crate::store::tests::store_with_conversation();
    store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE repositories SET path=?1 WHERE id='repository-1'",
            [root.path().to_string_lossy().as_ref()],
        )
        .unwrap();
    assert_eq!(
        library_root(&store, "user-1", "repository-1", None).unwrap(),
        root.path().canonicalize().unwrap()
    );
    assert!(library_root(&store, "user-2", "repository-1", None).is_err());
    assert!(library_root(&store, "user-1", "missing", Some("thread-1")).is_err());
    assert!(library_root(&store, "user-1", "repository-1", Some("missing")).is_err());
    store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE threads SET state='archived' WHERE id='thread-1'",
            [],
        )
        .unwrap();
    assert!(library_root(&store, "user-1", "repository-1", Some("thread-1")).is_err());
}
