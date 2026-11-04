//! Manifest discovery and the exact-scope lookup for personal result resources.
use super::personal_receipt_tests::{fixture, report, worker, Fixture};
use super::*;
use crate::orchestration::message::ResultSource;
use serde_json::Value;

pub(super) const ART: &str = "art_0a1b2c3d-0000-4000-8000-000000000001";
pub(super) const CANVAS: &str = "cp_0a1b2c3d-0000-4000-8000-000000000002";

pub(super) fn receipt(f: &Fixture) -> Value {
    worker(f, true)["personalReceipt"].clone()
}

/// The Task-level inventory (`personalResources`) of the active run, no worker association.
pub(super) fn inventory_value(f: &Fixture) -> Value {
    let run = f
        .tasks
        .read_orchestration(
            &f.tree.store,
            "user-1",
            &thread_of(f),
            crate::store::orchestration::message_fixture::NOW + 1,
        )
        .unwrap()
        .unwrap();
    serde_json::to_value(run).unwrap()["personalResources"].clone()
}

pub(super) fn artifact(f: &Fixture, root: &str, slug: &str, id: &str, version: u32) {
    let dir = f.folder.join(root).join(slug);
    std::fs::create_dir_all(&dir).unwrap();
    let manifest = serde_json::json!({"schema":1,"id":id,"title":"Plan page","slug":slug,
        "entry":"index.html","createdAt":"2026-01-01T00:00:00Z","updatedAt":"2026-01-01T00:00:00Z",
        "currentVersion":version,"files":["index.html"]});
    std::fs::write(dir.join("artifact.json"), manifest.to_string()).unwrap();
}

pub(super) fn canvas(f: &Fixture, slug: &str, id: &str) {
    let dir = f.folder.join("canvases").join(slug);
    std::fs::create_dir_all(dir.join("pages")).unwrap();
    std::fs::write(dir.join("pages/001-home.jsonl"), "{}").unwrap();
    let manifest = serde_json::json!({"schema":1,"id":id,"title":"Landing","createdAt":"2026-01-01T00:00:00Z",
        "engine":"exec-studio@1","root":"root","pages":[{"id":"p1","name":"Home","file":"pages/001-home.jsonl"}],"media":[]});
    std::fs::write(dir.join("canvas.json"), manifest.to_string()).unwrap();
}

pub(super) fn thread_of(f: &Fixture) -> String {
    f.tree
        .store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT thread_id FROM runs WHERE id=?1",
            [&f.tree.run_id],
            |r| r.get(0),
        )
        .unwrap()
}

fn lookup(
    f: &Fixture,
    user: &str,
    generation: i64,
    revision: i64,
    id: &str,
) -> Option<PersonalResourceCandidate> {
    f.tasks
        .resolve_personal_resource(
            &f.tree.store,
            user,
            &thread_of(f),
            &f.tree.run_id,
            &PersonalResourceLookup {
                worker_id: &f.tree.a.id,
                generation,
                report_revision: revision,
                resource_id: id,
            },
        )
        .unwrap()
}

#[cfg(unix)]
#[test]
fn symlinked_files_and_manifest_folders_are_never_resources() {
    let f = fixture();
    std::fs::write(f.folder.join("real.md"), "x").unwrap();
    std::os::unix::fs::symlink(f.folder.join("real.md"), f.folder.join("link.md")).unwrap();
    artifact(&f, "elsewhere", "real-art", ART, 1);
    std::fs::create_dir(f.folder.join("artifacts")).unwrap();
    std::os::unix::fs::symlink(
        f.folder.join("elsewhere/real-art"),
        f.folder.join("artifacts/linked"),
    )
    .unwrap();
    report(&f, ResultSource::Reported, &["link.md"]);
    let value = receipt(&f);
    assert!(value.get("resources").is_none());
    assert_eq!(value["missingArtifacts"], serde_json::json!(["link.md"]));
}

#[test]
fn artifact_and_canvas_manifests_are_discovered_with_truthful_state_and_reused_ids() {
    let f = fixture();
    artifact(&f, "artifacts", "plan", ART, 3);
    artifact(
        &f,
        ".exec/.drafts/artifacts",
        "wip",
        "art_0a1b2c3d-0000-4000-8000-000000000009",
        1,
    );
    artifact(&f, "artifacts", "bad", "not-an-id", 1);
    canvas(&f, "landing", CANVAS);
    report(&f, ResultSource::Reported, &[]);
    assert_eq!(
        receipt(&f)["status"],
        "ready",
        "discovery never changes the verdict"
    );
    let value = serde_json::json!({"resources": inventory_value(&f)});
    let by_id = |id: &str| {
        value["resources"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["resourceId"] == id)
            .cloned()
    };
    let saved = by_id(ART).unwrap();
    assert_eq!(
        (
            saved["kind"].as_str(),
            saved["state"].as_str(),
            saved["version"].as_str()
        ),
        (Some("artifact"), Some("saved"), Some("v3"))
    );
    let draft = by_id("art_0a1b2c3d-0000-4000-8000-000000000009").unwrap();
    assert_eq!(draft["state"], "draft");
    let board = by_id(CANVAS).unwrap();
    assert_eq!(
        (board["kind"].as_str(), board["title"].as_str()),
        (Some("canvas"), Some("Landing"))
    );
    assert_eq!(value["resources"].as_array().unwrap().len(), 3);
    let before = board["version"].clone();
    std::fs::write(
        f.folder.join("canvases/landing/pages/001-home.jsonl"),
        "{\"a\":1}",
    )
    .unwrap();
    let after = inventory_value(&f)
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["resourceId"] == CANVAS)
        .unwrap()["version"]
        .clone();
    assert_ne!(before, after, "a page edit changes the canvas version");
}

#[test]
fn lookup_honors_only_the_exact_owner_generation_revision_and_known_descriptor() {
    let f = fixture();
    std::fs::write(f.folder.join("report.md"), "Done").unwrap();
    artifact(&f, "artifacts", "plan", ART, 1);
    report(&f, ResultSource::Reported, &["report.md"]);
    let value = receipt(&f);
    let revision = value["reportRevision"].as_i64().unwrap();
    let file_id = value["resources"][0]["resourceId"]
        .as_str()
        .unwrap()
        .to_string();
    let found = lookup(&f, "user-1", 1, revision, &file_id).unwrap();
    assert_eq!(
        found.target,
        PersonalResourceTarget::File {
            relative: "report.md".into()
        }
    );
    assert!(
        lookup(&f, "user-1", 1, revision, ART).is_none(),
        "an undeclared manifest is not the worker's"
    );
    let art = f
        .tasks
        .resolve_personal_task_resource(
            &f.tree.store,
            "user-1",
            &thread_of(&f),
            &f.tree.run_id,
            ART,
        )
        .unwrap()
        .unwrap();
    assert_eq!(
        art.target,
        PersonalResourceTarget::Artifact {
            slug: "plan".into(),
            draft: false
        }
    );
    assert!(lookup(&f, "other-user", 1, revision, &file_id).is_none());
    assert!(lookup(&f, "user-1", 2, revision, &file_id).is_none());
    assert!(lookup(&f, "user-1", 1, revision + 1, &file_id).is_none());
    assert!(lookup(
        &f,
        "user-1",
        1,
        revision,
        "file_00000000000000000000000000000000"
    )
    .is_none());
    std::fs::remove_file(f.folder.join("report.md")).unwrap();
    assert!(
        lookup(&f, "user-1", 1, revision, &file_id).is_none(),
        "a deleted file no longer resolves"
    );
}
