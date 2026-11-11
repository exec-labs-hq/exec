use serde_json::{json, Value};

use super::artifact::{manifest_is_valid, ArtifactKind, ArtifactManifest, MAX_ORIGIN_ID_CHARS};

/// A manifest exactly as every build before `kind` wrote it.
fn legacy() -> Value {
    json!({
        "schema": 1,
        "id": "art_0a1b2c3d-0000-4000-8000-000000000000",
        "title": "Flow",
        "slug": "flow",
        "entry": "index.html",
        "createdAt": "2026-01-01T00:00:00Z",
        "updatedAt": "2026-01-01T00:00:00Z",
        "currentVersion": 2,
        "files": ["index.html"]
    })
}

fn parse(value: Value) -> ArtifactManifest {
    serde_json::from_value(value).expect("manifest parses")
}

#[test]
fn a_manifest_without_kind_is_an_artifact_and_keeps_its_exact_fields() {
    let manifest = parse(legacy());
    assert_eq!(manifest.kind, ArtifactKind::Artifact);
    assert!(manifest_is_valid(&manifest));
    // Writing it back must not add fields an older build would not understand.
    assert_eq!(serde_json::to_value(&manifest).unwrap(), legacy());
}

#[test]
fn an_explanation_round_trips_with_its_kind_and_origin() {
    let mut value = legacy();
    value["kind"] = json!("explanation");
    value["originConversationId"] = json!("conv_1");
    value["originTurnId"] = json!("turn_9");
    let manifest = parse(value.clone());
    assert_eq!(manifest.kind, ArtifactKind::Explanation);
    assert_eq!(manifest.origin_conversation_id.as_deref(), Some("conv_1"));
    assert_eq!(serde_json::to_value(&manifest).unwrap(), value);
}

#[test]
fn an_unknown_kind_reads_as_an_artifact_and_stays_valid() {
    let mut value = legacy();
    value["kind"] = json!("dashboard-from-the-future");
    let manifest = parse(value);
    assert_eq!(manifest.kind, ArtifactKind::Artifact);
    assert!(manifest_is_valid(&manifest));
}

#[test]
fn origin_ids_are_bounded_printable_and_never_empty() {
    let with_origin = |id: &str| {
        let mut value = legacy();
        value["originConversationId"] = json!(id);
        manifest_is_valid(&parse(value))
    };
    assert!(with_origin(&"c".repeat(MAX_ORIGIN_ID_CHARS)));
    assert!(!with_origin(&"c".repeat(MAX_ORIGIN_ID_CHARS + 1)));
    assert!(!with_origin(""));
    assert!(!with_origin("conv\n1"));
}
