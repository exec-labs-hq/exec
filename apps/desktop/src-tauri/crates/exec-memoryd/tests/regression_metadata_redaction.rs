//! Ingest metadata is untrusted event content and must not bypass redaction.

use exec_memoryd::ingest::envelope::IngestEventEnvelope;
use exec_memoryd::ingest::pipeline::ingest_single_event;
use serde_json::json;

#[path = "support/memory_v2.rs"]
mod memory_v2;

#[test]
fn nested_metadata_secrets_are_not_persisted() {
    let mut conn = memory_v2::migrated_database();
    ingest_single_event(
        &mut conn,
        &IngestEventEnvelope {
            harness_id: "codex".into(),
            native_session_id: "metadata-redaction".into(),
            logical_key: "metadata-event".into(),
            event_kind: "tool_result".into(),
            sequence: 1,
            occurred_at: 1,
            role: Some("tool".into()),
            tool_name: Some("shell".into()),
            content: Some("Safe visible text".into()),
            result_summary: None,
            metadata: Some(json!({
                "nested": {
                    "access_token": "metadata-secret-123456789",
                    "note": "metadata-secret-123456789 was printed again"
                },
                "count": 2
            })),
            workspace_root: None,
            project_id: None,
            outcome: None,
        },
        None,
        "user",
    )
    .unwrap();

    let stored: String = conn
        .query_row(
            "SELECT metadata_json FROM trajectory_events WHERE is_active = 1",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert!(!stored.contains("metadata-secret-123456789"));
    assert!(stored.contains("[REDACTED]"));
    assert!(stored.contains("\"count\":2"));
}
