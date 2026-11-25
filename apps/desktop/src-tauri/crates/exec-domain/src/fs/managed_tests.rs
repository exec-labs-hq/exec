use super::*;
use std::fs;

fn tree() -> tempfile::TempDir {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonicalize().unwrap();
    for (collection, manifest) in [
        ("canvases", "canvas.json"),
        ("editor", "canvas.json"),
        ("artifacts", "artifact.json"),
    ] {
        fs::create_dir_all(root.join(collection).join("first-cut")).unwrap();
        fs::write(root.join(collection).join("first-cut").join(manifest), "{}").unwrap();
    }
    fs::create_dir_all(root.join("src/artifacts")).unwrap();
    fs::create_dir_all(root.join("notes/plain")).unwrap();
    dir
}

#[test]
fn resource_folders_their_collections_and_ancestors_are_managed() {
    let dir = tree();
    let root = dir.path().canonicalize().unwrap();
    for managed in [
        "canvases/first-cut",
        "editor/first-cut",
        "artifacts/first-cut",
        "canvases",
        "editor",
        "artifacts",
    ] {
        assert!(
            is_managed_resource_path(&root, &root.join(managed)),
            "{managed}"
        );
        assert_eq!(
            refuse_managed_resource(&root, &root.join(managed))
                .unwrap_err()
                .code,
            "resource_managed"
        );
    }
    fs::create_dir_all(root.join(".exec/design/first-cut")).unwrap();
    fs::write(root.join(".exec/design/first-cut/canvas.json"), "{}").unwrap();
    for managed in [".exec/design/first-cut", ".exec/design", ".exec"] {
        assert!(
            is_managed_resource_path(&root, &root.join(managed)),
            "{managed}"
        );
    }
}

#[test]
fn ordinary_folders_and_empty_collections_stay_free() {
    let dir = tree();
    let root = dir.path().canonicalize().unwrap();
    for free in [
        "src",
        "src/artifacts",
        "notes",
        "notes/plain",
        "canvases/first-cut/canvas.json",
    ] {
        let path = root.join(free);
        assert!(!is_managed_resource_path(&root, &path), "{free}");
    }
    fs::create_dir_all(root.join("canvases/plain-folder")).unwrap();
    assert!(!is_managed_resource_path(
        &root,
        &root.join("canvases/plain-folder")
    ));
    fs::remove_dir_all(root.join("artifacts/first-cut")).unwrap();
    assert!(!is_managed_resource_path(&root, &root.join("artifacts")));
}
