use std::path::{Path, PathBuf};

use crate::store::Store;

use super::catalog::MANAGED_MARKER;
use super::{publish_first_use, repair};

fn store() -> Store {
    Store::open_in_memory().unwrap()
}

#[test]
fn a_first_publish_writes_plain_files_and_a_hidden_marker() {
    let home = tempdir();
    std::fs::create_dir_all(home.path().join(".claude")).unwrap();
    let store = store();
    publish_first_use(&store, home.path(), 1);

    let directory = home.path().join(".claude/skills/exec-orchestrator");
    let body = std::fs::read_to_string(directory.join("SKILL.md")).unwrap();
    assert!(body.contains("Exec Orchestrator"));
    assert!(
        !body.to_lowercase().contains("hash") && !body.contains("version:"),
        "the vendor file carries no visible version or hash"
    );
    assert!(directory.join(MANAGED_MARKER).is_file());

    let recorded = store.skill_installations().unwrap();
    assert!(recorded
        .iter()
        .any(|entry| entry.destination == "claude" && entry.state == "installed"));
}

#[test]
fn a_missing_parent_is_simply_not_published_to() {
    let home = tempdir();
    // Neither ~/.agents nor ~/.claude exists.
    let store = store();
    publish_first_use(&store, home.path(), 1);
    assert!(store.skill_installations().unwrap().is_empty());
    assert!(!home.path().join(".claude").exists());
}

#[test]
fn a_conflicting_user_directory_is_left_untouched() {
    let home = tempdir();
    let directory = home.path().join(".agents/skills/exec-orchestrator");
    std::fs::create_dir_all(&directory).unwrap();
    std::fs::write(directory.join("SKILL.md"), "the user's own skill").unwrap();
    let store = store();
    publish_first_use(&store, home.path(), 1);

    assert_eq!(
        std::fs::read_to_string(directory.join("SKILL.md")).unwrap(),
        "the user's own skill",
        "a directory Exec did not create is never overwritten"
    );
    let recorded = store.skill_installations().unwrap();
    assert!(recorded.iter().any(|entry| entry.destination == "agents"
        && entry.skill_name == "exec-orchestrator"
        && entry.state == "conflict"));
}

#[test]
fn a_second_launch_does_not_rewrite_a_managed_file() {
    let home = tempdir();
    std::fs::create_dir_all(home.path().join(".claude")).unwrap();
    let store = store();
    publish_first_use(&store, home.path(), 1);
    let path = home.path().join(".claude/skills/exec-worker/SKILL.md");
    std::fs::write(&path, "edited between launches").unwrap();
    publish_first_use(&store, home.path(), 2);
    assert_eq!(
        std::fs::read_to_string(&path).unwrap(),
        "edited between launches",
        "first-use publication does not run again over a managed file"
    );
}

#[test]
fn a_launch_refreshes_a_managed_file_when_the_canonical_body_changed() {
    let home = tempdir();
    std::fs::create_dir_all(home.path().join(".claude")).unwrap();
    let store = store();
    publish_first_use(&store, home.path(), 1);
    let dir = home.path().join(".claude/skills/exec-orchestrator");
    // Simulate a stale managed copy from an older Exec: an out-of-date body and
    // a marker whose fingerprint no longer matches the current catalog.
    std::fs::write(dir.join("SKILL.md"), "stale body from an older Exec").unwrap();
    std::fs::write(
        dir.join(MANAGED_MARKER),
        "Managed by Exec. Do not edit; changes are overwritten.\nfingerprint: 0000000000000000\n",
    )
    .unwrap();
    publish_first_use(&store, home.path(), 2);
    assert!(
        std::fs::read_to_string(dir.join("SKILL.md"))
            .unwrap()
            .contains("Exec Orchestrator"),
        "a managed skill that drifted from the catalog is refreshed on the next launch"
    );
}

#[test]
fn repair_rewrites_a_managed_file_but_still_refuses_a_conflict() {
    let home = tempdir();
    std::fs::create_dir_all(home.path().join(".claude")).unwrap();
    let store = store();
    publish_first_use(&store, home.path(), 1);
    let path = home.path().join(".claude/skills/exec-worker/SKILL.md");
    std::fs::write(&path, "damaged").unwrap();
    repair(&store, home.path(), 2);
    assert!(std::fs::read_to_string(&path)
        .unwrap()
        .contains("Exec Worker"));

    // A conflicting user directory is still refused by repair.
    let conflict = home.path().join(".agents/skills/exec-orchestrator");
    std::fs::create_dir_all(&conflict).unwrap();
    std::fs::write(conflict.join("SKILL.md"), "mine").unwrap();
    repair(&store, home.path(), 3);
    assert_eq!(
        std::fs::read_to_string(conflict.join("SKILL.md")).unwrap(),
        "mine"
    );
}

struct TempDir {
    path: PathBuf,
}

impl TempDir {
    fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.path);
    }
}

fn tempdir() -> TempDir {
    let path = std::env::temp_dir().join(format!("exec-skill-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&path).unwrap();
    TempDir { path }
}
