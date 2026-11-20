use super::{process_project_event, RetainedEvent};
use serde_json::{json, Value};
use std::sync::atomic::Ordering;

#[path = "event_fixture.rs"]
mod fixture;
use fixture::{Fixture, ReadGate};

fn history() -> Value {
    json!({"revision":1,"canUndo":true,"canRedo":false,"undoLabel":"Move","redoLabel":null})
}

#[tokio::test]
async fn malformed_known_sync_fails_the_actual_captured_connection() {
    let fixture = Fixture::new().await;
    fixture
        .event(
            "sync.update",
            json!({"projectId":fixture.project.id,
        "update":"AA==","origin":{}}),
        )
        .await;
    let failures = fixture.failures.load(Ordering::Acquire);
    let alive = fixture.connection.alive.load(Ordering::Acquire);
    fixture.close().await;
    assert_eq!(failures, 1);
    assert!(!alive);
    assert!(fixture.published.lock().unwrap().is_empty());
}

#[tokio::test]
async fn malformed_known_history_and_conflict_fail_without_publication() {
    for (name, data) in [
        (
            "history.changed",
            json!({"projectId":"cp_test","clientId":"client-a","history":{"revision":-1}}),
        ),
        (
            "project.conflict",
            json!({"projectId":"cp_test","conflict":{"externalChangedFiles":["../secret"],"mergeConflicts":[]}}),
        ),
    ] {
        let fixture = Fixture::new().await;
        fixture.event(name, data).await;
        let failures = fixture.failures.load(Ordering::Acquire);
        fixture.close().await;
        assert_eq!(failures, 1, "{name}");
        assert!(fixture.published.lock().unwrap().is_empty());
    }
}

#[tokio::test]
async fn malformed_checked_uuid_payload_fails_current_and_cleans_owned_file() {
    let fixture = Fixture::new().await;
    let mut marker = fixture.marker(json!({"projectId":fixture.project.id,"update":"AA==",
        "origin":{"actor":"person:test","label":"Move"}}));
    let file = marker["file"].as_str().unwrap().to_owned();
    marker["sha256"] = json!("0".repeat(64));
    fixture.event("sync.update", marker).await;
    let failures = fixture.failures.load(Ordering::Acquire);
    let removed = !fixture.project.blob_dir.join(file).exists();
    fixture.close().await;
    assert_eq!(failures, 1);
    assert!(removed);
}

#[tokio::test]
async fn obsolete_failed_physical_read_never_fails_its_actual_replacement() {
    let fixture = Fixture::new().await;
    let marker =
        fixture.marker(json!({"projectId":fixture.project.id,"update":"AA==","origin":{}}));
    let mut gate = ReadGate::hold(&fixture);
    let replacement = fixture::connection(2).await;
    let replace = async {
        gate.reached().await;
        *fixture.current.lock().unwrap() = replacement.clone();
        fixture.project.generation.store(2, Ordering::Release);
        gate.release();
    };
    tokio::join!(fixture.event("sync.update", marker), replace);
    let replacement_alive = replacement.is_ready();
    let failures = fixture.failures.load(Ordering::Acquire);
    fixture.close().await;
    assert_eq!(failures, 0);
    assert!(replacement_alive);
    assert!(fixture.published.lock().unwrap().is_empty());
}

#[tokio::test]
async fn retired_target_and_unknown_name_have_no_effects_or_file_access() {
    let fixture = Fixture::new().await;
    fixture
        .project
        .retire_client("client-a", &std::sync::atomic::AtomicU64::new(0))
        .unwrap();
    fixture
        .event(
            "history.changed",
            json!({"projectId":fixture.project.id,"clientId":"client-a","history":null}),
        )
        .await;
    let marker = fixture.marker(json!({"projectId":fixture.project.id}));
    let file = marker["file"].as_str().unwrap();
    fixture.event("unknown.event", marker.clone()).await;
    let untouched = fixture.project.blob_dir.join(file).exists();
    let failures = fixture.failures.load(Ordering::Acquire);
    fixture.close().await;
    assert!(untouched);
    assert_eq!(failures, 0);
    assert!(fixture.published.lock().unwrap().is_empty());
}

#[tokio::test]
async fn valid_history_and_conflict_publish_exact_public_dtos() {
    let fixture = Fixture::new().await;
    let history = json!({"projectId":fixture.project.id,"clientId":"client-a","history":history()});
    let conflict = json!({"projectId":fixture.project.id,"conflict":{"externalChangedFiles":[],"mergeConflicts":[]}});
    fixture.event("history.changed", history.clone()).await;
    fixture.event("project.conflict", conflict.clone()).await;
    fixture.close().await;
    assert_eq!(
        *fixture.published.lock().unwrap(),
        vec![
            ("studio://history".into(), history),
            ("studio://conflict".into(), conflict)
        ]
    );
}

#[tokio::test]
async fn manifest_catalog_change_uses_the_retained_thread_before_later_save_steps() {
    let fixture = Fixture::new().await;
    let at = "2026-11-20T12:00:00Z";
    fixture
        .event(
            "project.catalogChanged",
            json!({"projectId":fixture.project.id,"threadId":"foreign"}),
        )
        .await;
    fixture
        .event(
            "project.catalogChanged",
            json!({"projectId":fixture.project.id}),
        )
        .await;
    assert!(fixture.project.saved_hashes.lock().unwrap().is_empty());
    fixture
        .event(
            "project.saveFailed",
            json!({"projectId":fixture.project.id}),
        )
        .await;
    fixture
        .event(
            "project.saved",
            json!({"projectId":fixture.project.id,"at":at,
        "fileHashes":{"canvas.json":"0".repeat(64)},"titleChanged":true}),
        )
        .await;
    fixture.close().await;
    assert_eq!(
        *fixture.published.lock().unwrap(),
        vec![
            (
                "studio://catalog-changed".into(),
                json!({"threadId":fixture.project.grant.thread_id})
            ),
            (
                "studio://save-failed".into(),
                json!({"projectId":fixture.project.id,
                    "message":"Canvas could not save this change. Your edit is still available."})
            ),
            (
                "studio://saved".into(),
                json!({"projectId":fixture.project.id,"at":at})
            ),
        ]
    );
}

#[tokio::test]
async fn catalog_change_requires_the_current_generation() {
    let fixture = Fixture::new().await;
    let marker = fixture.marker(json!({"projectId":fixture.project.id}));
    let mut gate = ReadGate::hold(&fixture);
    let replace = async {
        gate.reached().await;
        fixture.project.generation.store(2, Ordering::Release);
        gate.release();
    };
    tokio::join!(fixture.event("project.catalogChanged", marker), replace);
    fixture.close().await;
    assert!(fixture.published.lock().unwrap().is_empty());
    assert!(fixture.project.saved_hashes.lock().unwrap().is_empty());
}
