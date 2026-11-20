//! Unsaved Canvases live in a native-owned folder beside the managed Task folder.
use super::*;
use crate::store::ledger::NewConversationBinding;
use crate::store::orchestration::message_fixture::{swarm, NOW};
use serde_json::{json, Value};
use std::path::Path;

const CANVAS_ID: &str = "cp_0a1b2c3d-0000-4000-8000-0000000000aa";

fn write_canvas(base: &Path, slug: &str, title: &str) {
    let dir = base.join("canvases").join(slug);
    std::fs::create_dir_all(dir.join("pages")).unwrap();
    std::fs::write(dir.join("pages/001-home.jsonl"), "{}").unwrap();
    let manifest = json!({"schema":1,"id":CANVAS_ID,"title":title,"createdAt":"2026-01-01T00:00:00Z",
        "engine":"exec-studio@1","root":"root","pages":[{"id":"p1","name":"Home","file":"pages/001-home.jsonl"}],"media":[]});
    std::fs::write(dir.join("canvas.json"), manifest.to_string()).unwrap();
}

struct Chat {
    tasks: TaskService,
    store: std::sync::Arc<crate::store::Store>,
    thread: String,
    folder: std::path::PathBuf,
    drafts: std::path::PathBuf,
    _root: tempfile::TempDir,
}

fn chat() -> Chat {
    let tree = swarm();
    let root = tempfile::tempdir().unwrap();
    let tasks = TaskService::new(root.path().join("work_scopes")).unwrap();
    let thread = uuid::Uuid::new_v4().to_string();
    let created = tasks
        .create_personal_conversation(
            &tree.store,
            NewConversationBinding {
                id: &uuid::Uuid::new_v4().to_string(),
                thread_id: &thread,
                user_id: "user-1",
                title: "Direct",
                title_source: "generated",
                harness_id: "codex",
                selected_model_id: None,
                adapter_version: None,
                transcript_protocol: "v2",
                now: 2,
            },
        )
        .unwrap();
    let folder: std::path::PathBuf = created.worktree_path.into();
    let drafts = crate::paths::drafts_path_for_task_scope(&folder).unwrap();
    Chat {
        tasks,
        store: tree.store.clone(),
        thread,
        folder,
        drafts,
        _root: root,
    }
}

fn list(chat: &Chat) -> Value {
    serde_json::to_value(
        chat.tasks
            .list_personal_resources(&chat.store, "user-1", &chat.thread, NOW, None, 64)
            .unwrap(),
    )
    .unwrap()
}

#[test]
fn the_draft_folder_is_a_sibling_of_the_managed_folder_and_only_for_managed_folders() {
    let scope = Path::new("/data/work_scopes/abc");
    assert_eq!(
        crate::paths::drafts_path_for_task_scope(scope),
        Some(Path::new("/data/work_drafts/abc").to_path_buf())
    );
    for stray in ["/data/other/abc", "/abc", "/", "/data/work_scopes"] {
        assert_eq!(
            crate::paths::drafts_path_for_task_scope(Path::new(stray)),
            None,
            "{stray}"
        );
    }
}

#[test]
fn a_canvas_draft_is_listed_and_opens_as_a_draft_that_wins_over_its_saved_copy() {
    let chat = chat();
    write_canvas(&chat.drafts, "landing", "Draft title");
    let listed = list(&chat);
    assert_eq!(listed["resources"].as_array().unwrap().len(), 1);
    assert_eq!(listed["resources"][0]["state"], "draft");
    assert_eq!(listed["resources"][0]["kind"], "canvas");
    assert!(!listed
        .to_string()
        .contains(&chat.drafts.to_string_lossy().to_string()));
    write_canvas(&chat.folder, "landing", "Saved title");
    let listed = list(&chat);
    assert_eq!(
        listed["resources"].as_array().unwrap().len(),
        1,
        "one identity"
    );
    assert_eq!(listed["resources"][0]["title"], "Draft title");
    let opened = chat
        .tasks
        .open_personal_resource(
            &chat.store,
            &PersonalTarget {
                user: "user-1",
                thread: &chat.thread,
                resource_id: CANVAS_ID,
                claim: None,
                now_ms: NOW,
            },
        )
        .unwrap();
    let opened = serde_json::to_value(opened).unwrap();
    assert_eq!(
        opened["admission"],
        json!({"type":"canvas","projectId":CANVAS_ID,"slug":"landing","draft":true})
    );
}

#[cfg(unix)]
#[test]
fn a_linked_draft_folder_is_ignored() {
    let chat = chat();
    let elsewhere = tempfile::tempdir().unwrap();
    write_canvas(elsewhere.path(), "stolen", "Stolen");
    std::fs::create_dir_all(chat.drafts.parent().unwrap()).unwrap();
    std::os::unix::fs::symlink(elsewhere.path(), &chat.drafts).unwrap();
    assert!(list(&chat)["resources"].as_array().unwrap().is_empty());
}

#[test]
fn a_sketch_reopens_by_id_beyond_the_inventory_cutoff() {
    let chat = chat();
    for index in 0..10 {
        let slug = format!("canvas-{index:02}");
        write_canvas(&chat.drafts, &slug, &slug);
        let path = chat.drafts.join("canvases").join(&slug).join("canvas.json");
        let mut manifest: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        let id = format!("cp_{index:02}");
        manifest["id"] = json!(id);
        std::fs::write(path, manifest.to_string()).unwrap();
    }
    write_canvas(&chat.drafts, "sketch", "A kept sketch");
    let path = chat.drafts.join("canvases/sketch/canvas.json");
    let mut manifest: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
    manifest["schema"] = json!(2);
    manifest["presentation"] = json!("sketch");
    std::fs::write(path, manifest.to_string()).unwrap();
    assert!(!list(&chat)["resources"]
        .as_array()
        .unwrap()
        .iter()
        .any(|row| row["resourceId"] == CANVAS_ID));
    let opened = chat
        .tasks
        .open_personal_resource(
            &chat.store,
            &PersonalTarget {
                user: "user-1",
                thread: &chat.thread,
                resource_id: CANVAS_ID,
                claim: None,
                now_ms: NOW,
            },
        )
        .unwrap();
    let opened = serde_json::to_value(opened).unwrap();
    assert!(opened.get("presentation").is_none());
    assert_eq!(opened["admission"]["draft"], true);
    assert_eq!(opened["admission"]["slug"], "sketch");
    assert_eq!(opened["admission"]["projectId"], CANVAS_ID);
}
