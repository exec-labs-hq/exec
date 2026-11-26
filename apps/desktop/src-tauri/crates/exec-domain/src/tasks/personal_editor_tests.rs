use super::personal_manifest_tests::thread_of;
use super::personal_open_tests::open;
use super::personal_receipt_tests::{fixture, report};
use super::{PersonalTarget, TaskService};
use crate::orchestration::message::ResultSource;
use crate::store::ledger::NewConversationBinding;
use crate::store::orchestration::message_fixture::{swarm, NOW};
use crate::store::Store;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

const SAVED: &str = "cp_00000001-0000-4000-8000-000000000001";
const DRAFT: &str = "cp_00000002-0000-4000-8000-000000000001";
const CANVAS: &str = "cp_00000003-0000-4000-8000-000000000001";

fn studio(base: &Path, root: &str, slug: &str, id: &str, legacy_video: bool) {
    let directory = base.join(root).join(slug);
    std::fs::create_dir_all(directory.join("pages")).unwrap();
    std::fs::write(directory.join("pages/001-main.jsonl"), "{}").unwrap();
    let mut manifest = json!({
        "schema":1, "id":id, "title":slug, "createdAt":"2026-01-01T00:00:00Z",
        "engine":"exec-studio@1", "root":"root",
        "pages":[{"id":"p1", "name":"Home", "file":"pages/001-main.jsonl"}], "media":[]
    });
    if legacy_video {
        manifest["timeline"] = json!({"tracks":[], "clips":[]});
    }
    std::fs::write(directory.join("canvas.json"), manifest.to_string()).unwrap();
}

fn bot(tasks: &TaskService, store: &Store) -> (String, PathBuf) {
    let thread = uuid::Uuid::new_v4().to_string();
    let created = tasks
        .create_personal_conversation(
            store,
            NewConversationBinding {
                id: &uuid::Uuid::new_v4().to_string(),
                thread_id: &thread,
                user_id: "user-1",
                title: "Bot",
                title_source: "generated",
                harness_id: "codex",
                selected_model_id: None,
                adapter_version: None,
                transcript_protocol: "v2",
                now: 2,
            },
        )
        .unwrap();
    (thread, created.worktree_path.into())
}

#[test]
fn a_bot_lists_and_opens_its_saved_and_private_editors_without_exposing_another_scope() {
    let tree = swarm();
    let workspace = tempfile::tempdir().unwrap();
    let tasks = TaskService::new(workspace.path().join("work_scopes")).unwrap();
    let (thread, folder) = bot(&tasks, &tree.store);
    let (other_thread, _) = bot(&tasks, &tree.store);
    let list = |user, thread| {
        tasks
            .list_personal_resources(&tree.store, user, thread, NOW, None, 64)
            .map(|listed| serde_json::to_value(listed).unwrap())
            .map_err(|error| error.code)
    };
    let open = |thread, id| {
        tasks
            .open_personal_resource(
                &tree.store,
                &PersonalTarget {
                    user: "user-1",
                    thread,
                    resource_id: id,
                    claim: None,
                    now_ms: NOW,
                },
            )
            .map(|opened| serde_json::to_value(opened).unwrap())
            .map_err(|error| error.code)
    };
    let drafts = crate::paths::drafts_path_for_task_scope(&folder).unwrap();
    studio(&folder, "editor", "launch", SAVED, false);
    studio(&drafts, "editor", "private-cut", DRAFT, false);
    studio(&folder, "canvases", "cover", CANVAS, false);

    let resources: Value = list("user-1", &thread).unwrap();
    let rows = resources["resources"].as_array().unwrap();
    for (id, slug, draft) in [(SAVED, "launch", false), (DRAFT, "private-cut", true)] {
        let row = rows.iter().find(|row| row["resourceId"] == id).unwrap();
        assert_eq!(row["kind"], "canvas");
        assert_eq!(row["surface"], "editor");
        assert_eq!(row["state"], if draft { "draft" } else { "saved" });
        let opened = open(&thread, id).unwrap();
        assert_eq!(opened["surface"], "editor");
        assert_eq!(
            opened["admission"],
            json!({
                "type":"canvas","projectId":id,"slug":slug,"draft":draft,"surface":"editor"
            })
        );
        assert_eq!(open(&other_thread, id).unwrap_err(), "not_found");
    }
    let other = list("user-1", &other_thread).unwrap();
    assert!(!other.to_string().contains(SAVED));
    assert!(!other.to_string().contains(DRAFT));
    assert_eq!(list("somebody-else", &thread).unwrap_err(), "not_found");

    let opened = open(&thread, CANVAS).unwrap();
    assert!(opened.get("surface").is_none());
    assert_eq!(
        opened["admission"],
        json!({
            "type":"canvas","projectId":CANVAS,"slug":"cover","draft":false
        })
    );
}

#[test]
fn a_worker_receipt_can_locate_an_editor_and_legacy_video_by_their_own_directory() {
    let f = fixture();
    let thread = thread_of(&f);
    studio(&f.folder, "editor", "launch", SAVED, false);
    studio(&f.folder, "canvases", "legacy-cut", DRAFT, true);
    report(
        &f,
        ResultSource::Reported,
        &[
            "editor/launch/canvas.json",
            "canvases/legacy-cut/canvas.json",
        ],
    );
    let run = f
        .tasks
        .read_orchestration(&f.tree.store, "user-1", &thread, NOW + 1)
        .unwrap()
        .unwrap();
    let worker = run
        .workers
        .iter()
        .find(|worker| worker.id == f.tree.a.id)
        .unwrap();
    let receipt = worker.personal_receipt.as_ref().unwrap();
    let claim = super::PersonalClaim {
        worker_id: worker.id.clone(),
        generation: receipt.generation,
        report_revision: receipt.report_revision.unwrap(),
    };
    for id in [SAVED, DRAFT] {
        let descriptor = receipt
            .resources
            .iter()
            .find(|resource| resource.resource_id == id)
            .expect("video receipt");
        assert_eq!(
            serde_json::to_value(descriptor).unwrap()["surface"],
            "editor"
        );
        let opened = open(&f, &thread, id, Some(&claim)).unwrap();
        assert_eq!(opened["admission"]["surface"], "editor");
    }
}
