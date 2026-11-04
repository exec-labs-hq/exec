//! Shared-contract validation, traversal safety and Task-level inventory provenance.
use super::personal_manifest_tests::{
    artifact, canvas, inventory_value, receipt, thread_of, ART, CANVAS,
};
use super::personal_receipt_tests::{fixture, report, Fixture};
use super::*;
use crate::orchestration::message::ResultSource;
use serde_json::{json, Value};

fn manifest_path(f: &Fixture) -> std::path::PathBuf {
    f.folder.join("canvases/landing/canvas.json")
}

fn edit_canvas(f: &Fixture, change: impl FnOnce(&mut Value)) {
    let mut value: Value =
        serde_json::from_slice(&std::fs::read(manifest_path(f)).unwrap()).unwrap();
    change(&mut value);
    std::fs::write(manifest_path(f), value.to_string()).unwrap();
}

fn inventory(f: &Fixture) -> Vec<String> {
    let value = inventory_value(f);
    value
        .as_array()
        .into_iter()
        .flatten()
        .map(|resource| resource["resourceId"].as_str().unwrap().to_string())
        .collect()
}

#[test]
fn canvas_with_traversal_missing_or_malformed_pages_is_never_a_resource() {
    let cases: Vec<fn(&mut Value)> = vec![
        |v| v["pages"][0]["file"] = json!("../../../outside.jsonl"),
        |v| v["pages"][0]["file"] = json!("pages/./001-home.jsonl"),
        |v| v["pages"][0]["file"] = json!("/etc/passwd"),
        |v| v["pages"][0]["file"] = json!("pages/002-gone.jsonl"),
        |v| v["pages"][0]["file"] = json!("pages\\001-home.jsonl"),
        |v| {
            v.as_object_mut().unwrap().remove("root");
        },
        |v| {
            v.as_object_mut().unwrap().remove("media");
        },
        |v| v["pages"][0]["id"] = json!(""),
        |v| {
            v["media"] = json!([{"hash":"zz","ext":"png","mime":"image/png","bytes":1,"width":1,"height":1,"source":"imported"}]);
        },
    ];
    for (index, change) in cases.iter().enumerate() {
        let f = fixture();
        canvas(&f, "landing", CANVAS);
        std::fs::write(f.folder.join("outside.jsonl"), "{}").unwrap();
        edit_canvas(&f, change);
        report(&f, ResultSource::Reported, &[]);
        assert!(
            receipt(&f).get("resources").is_none() && inventory(&f).is_empty(),
            "case {index} must not be discovered"
        );
    }
}

#[test]
fn canvas_with_a_page_missing_among_valid_pages_is_not_saved() {
    let f = fixture();
    canvas(&f, "landing", CANVAS);
    edit_canvas(&f, |v| {
        v["pages"]
            .as_array_mut()
            .unwrap()
            .push(json!({"id":"p2","name":"Two","file":"pages/002-two.jsonl"}));
    });
    assert!(inventory(&f).is_empty());
    std::fs::write(f.folder.join("canvases/landing/pages/002-two.jsonl"), "{}").unwrap();
    assert_eq!(inventory(&f), vec![CANVAS.to_string()]);
}

#[test]
fn artifact_manifest_missing_required_fields_is_never_a_resource() {
    for field in ["slug", "createdAt", "updatedAt", "files", "currentVersion"] {
        let f = fixture();
        artifact(&f, "artifacts", "plan", ART, 1);
        let path = f.folder.join("artifacts/plan/artifact.json");
        let mut value: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        value.as_object_mut().unwrap().remove(field);
        std::fs::write(&path, value.to_string()).unwrap();
        assert!(inventory(&f).is_empty(), "missing {field}");
    }
}

#[test]
fn task_inventory_is_not_attributed_to_a_worker_without_its_own_declared_locator() {
    let f = fixture();
    artifact(&f, "artifacts", "plan", ART, 1);
    canvas(&f, "landing", CANVAS);
    report(&f, ResultSource::Reported, &[]);
    assert!(
        receipt(&f).get("resources").is_none(),
        "no sibling attribution"
    );
    assert_eq!(inventory(&f).len(), 2);
}

#[test]
fn worker_receipt_links_only_the_manifest_its_declared_file_points_into() {
    let f = fixture();
    artifact(&f, "artifacts", "plan", ART, 1);
    std::fs::write(f.folder.join("artifacts/plan/index.html"), "<p>x</p>").unwrap();
    canvas(&f, "landing", CANVAS);
    report(&f, ResultSource::Reported, &["artifacts/plan/index.html"]);
    let value = receipt(&f);
    let kinds: Vec<&str> = value["resources"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| r["kind"].as_str().unwrap())
        .collect();
    assert_eq!(kinds, vec!["file", "artifact"]);
    assert!(value["resources"].to_string().contains(ART));
    assert!(!value["resources"].to_string().contains(CANVAS));
}

#[test]
fn task_resource_lookup_is_scoped_to_the_owned_task_and_ignores_worker_reports() {
    let f = fixture();
    artifact(&f, "artifacts", "plan", ART, 1);
    let lookup = |user: &str, thread: &str, id: &str| {
        f.tasks
            .resolve_personal_task_resource(&f.tree.store, user, thread, &f.tree.run_id, id)
            .unwrap()
    };
    let thread = thread_of(&f);
    let found = lookup("user-1", &thread, ART).unwrap();
    assert_eq!(
        found.target,
        PersonalResourceTarget::Artifact {
            slug: "plan".into(),
            draft: false
        }
    );
    assert!(lookup("other-user", &thread, ART).is_none());
    assert!(lookup("user-1", "foreign-thread", ART).is_none());
    assert!(lookup(
        "user-1",
        &thread,
        "art_0a1b2c3d-0000-4000-8000-0000000000ff"
    )
    .is_none());
}
