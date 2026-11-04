//! Actual checked native paths under disposable grant roots; no UI authority fixture.
use super::*;
use std::fs;

struct Fixture {
    root: PathBuf,
    grant: Grant,
}
impl Fixture {
    fn new() -> Self {
        let root = std::env::temp_dir().join(format!("studio-paths-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&root).unwrap();
        let root = root.canonicalize().unwrap();
        let grant = Grant {
            read_only: false,
            thread_id: "thread".into(),
            actor: "person:test".into(),
            local_epoch: 1,
            account_epoch: 1,
            worktree: root.clone(),
            roots: vec![root.to_string_lossy().into_owned()],
        };
        Self { root, grant }
    }
    fn canvas(&self) -> PathBuf {
        let path = self.root.join("canvases/canvas");
        fs::create_dir_all(&path).unwrap();
        fs::write(path.join("canvas.json"), b"fixture manifest").unwrap();
        path
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

#[test]
fn invalid_renderer_folder_names_cannot_leave_canvases() {
    let fixture = Fixture::new();
    fixture.canvas();
    for value in [
        "../outside",
        "",
        "/absolute",
        "nested/canvas",
        "..",
        "%2e%2e",
        "-canvas",
        "canvas-",
        "Canvas",
    ] {
        assert!(
            project(&fixture.grant, Root::Saved, value).is_err(),
            "{value}"
        );
    }
    assert!(!fixture.root.join("outside").exists());
    assert_eq!(
        project(&fixture.grant, Root::Saved, "canvas").unwrap(),
        fixture.root.join("canvases/canvas")
    );
}

#[test]
fn unregistered_worktree_refusal_cannot_create_a_canvases_folder() {
    let fixture = Fixture::new();
    let mut grant = fixture.grant.clone();
    let registered = fixture.root.join("registered");
    fs::create_dir(&registered).unwrap();
    grant.roots = vec![registered.to_string_lossy().into_owned()];
    assert!(root(&grant, Root::Saved, true).is_err());
    assert!(!fixture.root.join("canvases").exists());
}

#[test]
fn missing_project_and_missing_manifest_have_the_explicit_project_missing_code() {
    let fixture = Fixture::new();
    assert_eq!(
        project(&fixture.grant, Root::Saved, "canvas")
            .unwrap_err()
            .code,
        "studio_project_missing"
    );
    let path = fixture.canvas();
    fs::remove_file(path.join("canvas.json")).unwrap();
    assert_eq!(
        project(&fixture.grant, Root::Saved, "canvas")
            .unwrap_err()
            .code,
        "studio_project_missing"
    );
}

#[cfg(unix)]
#[test]
fn symlinked_canvases_folder_cannot_open_or_create_in_its_target() {
    let fixture = Fixture::new();
    let outside = fixture.root.join("outside");
    fs::create_dir(&outside).unwrap();
    fs::write(outside.join("keep"), b"foreign owner").unwrap();
    std::os::unix::fs::symlink(&outside, fixture.root.join("canvases")).unwrap();
    assert!(root(&fixture.grant, Root::Saved, false).is_err());
    assert!(create_folder(&fixture.grant, Root::Saved, "New Canvas").is_err());
    assert_eq!(fs::read(outside.join("keep")).unwrap(), b"foreign owner");
    assert_eq!(fs::read_dir(outside).unwrap().count(), 1);
}

#[cfg(unix)]
#[test]
fn symlinked_project_and_manifest_cannot_read_the_targets() {
    let fixture = Fixture::new();
    let path = fixture.canvas();
    let moved = fixture.root.join("moved");
    fs::rename(&path, &moved).unwrap();
    std::os::unix::fs::symlink(&moved, &path).unwrap();
    assert!(project(&fixture.grant, Root::Saved, "canvas").is_err());
    fs::remove_file(&path).unwrap();
    fs::rename(&moved, &path).unwrap();
    let manifest = path.join("canvas.json");
    let outside = fixture.root.join("outside.json");
    fs::write(&outside, b"foreign manifest").unwrap();
    fs::remove_file(&manifest).unwrap();
    std::os::unix::fs::symlink(&outside, &manifest).unwrap();
    assert!(project(&fixture.grant, Root::Saved, "canvas").is_err());
    assert_eq!(fs::read(outside).unwrap(), b"foreign manifest");
}

#[cfg(unix)]
#[test]
fn symlinked_private_cache_cannot_create_into_the_foreign_target() {
    let fixture = Fixture::new();
    let exec = fixture.root.join(".exec");
    let outside = fixture.root.join("outside-cache");
    fs::create_dir(&exec).unwrap();
    fs::create_dir(&outside).unwrap();
    std::os::unix::fs::symlink(&outside, exec.join(".cache")).unwrap();
    assert!(blobs(&fixture.grant).is_err());
    assert_eq!(fs::read_dir(outside).unwrap().count(), 0);
}

#[test]
fn normal_create_uses_collision_safe_worktree_local_slugs() {
    let fixture = Fixture::new();
    let (first, first_slug) = create_folder(&fixture.grant, Root::Saved, "New Canvas").unwrap();
    let (second, second_slug) = create_folder(&fixture.grant, Root::Saved, "New Canvas").unwrap();
    assert_eq!(first_slug, "new-canvas");
    assert_eq!(second_slug, "new-canvas-2");
    assert_eq!(
        first.parent(),
        Some(fixture.root.join("canvases").as_path())
    );
    assert_eq!(second.parent(), first.parent());
    assert!(first.is_dir() && second.is_dir());
}

#[test]
fn wiring_sits_in_the_ignored_exec_design_folder_and_refuses_forged_slugs() {
    let fixture = Fixture::new();
    assert_eq!(
        wiring(&fixture.grant, Root::Saved, "canvas").unwrap(),
        fixture.root.join(".exec/design/canvas")
    );
    let ignore = fs::read_to_string(fixture.root.join(".exec/.gitignore")).unwrap();
    // Shared history is committed; only machine-only and in-progress folders are ignored.
    let rules: Vec<&str> = ignore.lines().collect();
    assert!(rules.contains(&"design/*/local/") && rules.contains(&"design/.*/"));
    assert!(!rules.contains(&"design/"));
    for value in ["../outside", "", "nested/canvas", "Canvas"] {
        assert!(
            wiring(&fixture.grant, Root::Saved, value).is_err(),
            "{value}"
        );
    }
    assert!(!fixture.root.join("outside").exists());
}

#[cfg(unix)]
#[test]
fn symlinked_wiring_folder_cannot_create_into_the_foreign_target() {
    let fixture = Fixture::new();
    let exec = fixture.root.join(".exec");
    let outside = fixture.root.join("outside-wiring");
    fs::create_dir(&exec).unwrap();
    fs::create_dir(&outside).unwrap();
    std::os::unix::fs::symlink(&outside, exec.join("design")).unwrap();
    assert!(wiring(&fixture.grant, Root::Saved, "canvas").is_err());
    assert_eq!(fs::read_dir(outside).unwrap().count(), 0);
}

#[test]
fn labels_name_the_folder_the_person_sees() {
    assert_eq!(
        dir_label(Root::Saved, "landing-page"),
        "canvases/landing-page"
    );
    assert_eq!(
        dir_label(Root::Drafts, "landing-page"),
        "drafts/landing-page"
    );
}
