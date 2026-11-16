use super::*;

fn folder() -> PathBuf {
    std::env::temp_dir().join(format!("exec-overlay-drawings-{}", uuid::Uuid::new_v4()))
}

fn names(dir: &Path) -> Vec<String> {
    let mut names: Vec<String> = fs::read_dir(dir)
        .unwrap()
        .flatten()
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .collect();
    names.sort();
    names
}

#[test]
fn a_picture_is_saved_in_a_new_folder_readable_only_by_its_owner() {
    use std::os::unix::fs::PermissionsExt;
    let dir = folder().join("overlay-drawings");
    let path = save(&dir, b"jpeg", 1_000).unwrap();
    assert_eq!(fs::read(&path).unwrap(), b"jpeg");
    assert_eq!(path.file_name().unwrap(), "drawing-1000.jpg");
    assert_eq!(fs::metadata(&dir).unwrap().permissions().mode() & 0o077, 0);
    assert_eq!(fs::metadata(&path).unwrap().permissions().mode() & 0o077, 0);
    fs::remove_dir_all(dir.parent().unwrap()).unwrap();
}

#[test]
fn only_the_newest_pictures_are_kept() {
    let dir = folder();
    for i in 0..KEEP_LAST as u64 + 5 {
        save(&dir, b"x", 10_000 + i).unwrap();
    }
    let kept = names(&dir);
    assert_eq!(kept.len(), KEEP_LAST);
    assert!(!kept.contains(&"drawing-10000.jpg".to_owned()));
    assert!(kept.contains(&format!("drawing-{}.jpg", 10_000 + KEEP_LAST as u64 + 4)));
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn old_pictures_are_removed_and_other_files_are_left_alone() {
    let dir = folder();
    save(&dir, b"old", 1_000).unwrap();
    fs::write(dir.join("notes.txt"), b"mine").unwrap();
    fs::write(dir.join("drawing-abc.jpg"), b"not ours").unwrap();
    save(&dir, b"new", KEEP_MS + 5_000).unwrap();
    assert_eq!(
        names(&dir),
        [
            format!("drawing-{}.jpg", KEEP_MS + 5_000).as_str(),
            "drawing-abc.jpg",
            "notes.txt"
        ]
    );
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn pre_existing_loose_folder_is_tightened_to_owner_only() {
    use std::os::unix::fs::PermissionsExt;
    let dir = folder();
    fs::create_dir_all(&dir).unwrap();
    fs::set_permissions(&dir, fs::Permissions::from_mode(0o755)).unwrap();
    assert_eq!(
        fs::metadata(&dir).unwrap().permissions().mode() & 0o077,
        0o055
    );

    save(&dir, b"jpeg", 1_000).unwrap();
    assert_eq!(fs::metadata(&dir).unwrap().permissions().mode() & 0o077, 0);
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn symlink_directory_and_symlink_target_file_are_refused() {
    use std::os::unix::fs::symlink;
    let root = folder();
    let real = root.join("real");
    fs::create_dir_all(&real).unwrap();

    let link_dir = root.join("overlay-drawings-link");
    symlink(&real, &link_dir).unwrap();
    assert!(save(&link_dir, b"jpeg", 2_000).is_err());

    let link_parent = root.join("parent-link");
    symlink(&real, &link_parent).unwrap();
    assert!(save(&link_parent.join("overlay-drawings"), b"jpeg", 2_500).is_err());

    let safe = root.join("safe");
    save(&safe, b"init", 1_000).unwrap();
    let victim = root.join("victim.txt");
    fs::write(&victim, b"untouched").unwrap();
    symlink(&victim, safe.join("drawing-3000.jpg")).unwrap();
    assert!(save(&safe, b"overwrite", 3_000).is_err());
    assert_eq!(fs::read(&victim).unwrap(), b"untouched");

    let first = save(&safe, b"one", 4_000).unwrap();
    let second = save(&safe, b"two", 4_000).unwrap();
    assert_ne!(first, second);
    assert_eq!(fs::read(&first).unwrap(), b"one");
    assert_eq!(fs::read(&second).unwrap(), b"two");
    prune(&safe, 4_000 + KEEP_MS + 1);
    assert!(!first.exists() && !second.exists());

    fs::remove_dir_all(&root).unwrap();
}
