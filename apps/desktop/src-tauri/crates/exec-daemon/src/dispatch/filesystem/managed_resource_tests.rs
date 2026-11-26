//! Direct IPC cannot rename or trash a saved resource folder, and ordinary folders still rename.
use std::fs;

use serde_json::json;

use crate::dispatch::filesystem::tests::{context, seeded, Seeded};

fn root(fixture: &Seeded) -> std::path::PathBuf {
    fixture
        ._guard
        .path()
        .canonicalize()
        .unwrap()
        .join("worktree")
}

fn call(
    fixture: &Seeded,
    name: &str,
    path: &std::path::Path,
    extra: serde_json::Value,
) -> Result<serde_json::Value, String> {
    let mut payload = json!({ "thread_id": "thread-1", "path": path.to_string_lossy() });
    payload
        .as_object_mut()
        .unwrap()
        .extend(extra.as_object().unwrap().clone());
    let ctx = context("user-1");
    let route = if name == "trash_workspace_entry" {
        crate::dispatch::filesystem_effects::dispatch
    } else {
        crate::dispatch::filesystem::dispatch
    };
    route(&fixture.daemon.services, &ctx, name, payload).map_err(|e| e.code)
}

#[test]
fn rename_and_trash_refuse_managed_folders_and_keep_the_resource_intact() {
    let fixture = seeded();
    let worktree = root(&fixture);
    let project = worktree.join("editor/first-cut");
    fs::create_dir_all(&project).unwrap();
    fs::write(project.join("canvas.json"), "{}").unwrap();
    fs::create_dir_all(worktree.join("notes/plain")).unwrap();

    for target in [project.clone(), worktree.join("editor")] {
        assert_eq!(
            call(
                &fixture,
                "rename_workspace_entry",
                &target,
                json!({ "name": "Final cut" })
            )
            .unwrap_err(),
            "resource_managed"
        );
        assert_eq!(
            call(&fixture, "trash_workspace_entry", &target, json!({})).unwrap_err(),
            "resource_managed"
        );
    }
    assert!(
        project.join("canvas.json").is_file(),
        "the same resource still opens"
    );
    assert!(!worktree.join("Final cut").exists() && !worktree.join("editor/Final cut").exists());

    let renamed = call(
        &fixture,
        "rename_workspace_entry",
        &worktree.join("notes/plain"),
        json!({ "name": "renamed" }),
    )
    .unwrap();
    assert_eq!(renamed["name"], "renamed");
    assert!(worktree.join("notes/renamed").is_dir());
}
