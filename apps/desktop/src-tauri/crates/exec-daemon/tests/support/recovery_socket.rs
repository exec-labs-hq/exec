//! Real native unary recovery round trip, including child Ack adaptation.
use exec_memory_protocol::{Actor, MemoryDraft, MemoryScopeKind, RawDraft, Via};
use exec_memoryd::db::{open_database, queries_memory, write_operations};
use serde_json::{json, Value};
use std::{fs, path::Path};

pub(crate) fn resolve_current(data_root: &Path, mut invoke: impl FnMut(&str, Value) -> Value) {
    let mut conn = open_database(&data_root.join("exec.db")).unwrap();
    let draft = MemoryDraft::tidy(RawDraft {
        title: "Socket recovery".into(),
        lines: vec!["Original socket fact.".into()],
        labels: vec![],
        applies_when: None,
        refs: vec![],
        scope_kind: MemoryScopeKind::UserGlobal,
        scope_id: None,
    })
    .unwrap();
    let note = queries_memory::create(&conn, &draft, &Actor::user(), Via::Ui, None, None).unwrap();
    let original = invoke("memory_get", json!({ "memory_id": note.id }));
    assert!(original.get("error").is_none(), "{original}");

    conn.execute_batch("CREATE TRIGGER stop_socket_receipt BEFORE INSERT ON memory_operation_receipts BEGIN SELECT RAISE(ABORT,'injected receipt failure'); END").unwrap();
    let interrupted = invoke(
        "memory_update",
        json!({
            "memory_id": note.id, "title": "Socket recovery",
            "body": "Intended socket fact.", "scope_kind": "user_global",
            "read_ref": original["result"]["memory"]["read_ref"],
            "operation_id": "socket-recovery",
        }),
    );
    conn.execute_batch("DROP TRIGGER stop_socket_receipt")
        .unwrap();
    assert!(interrupted.get("error").is_some(), "{interrupted}");
    let path = note.path.as_ref().unwrap();
    let current = fs::read_to_string(path)
        .unwrap()
        .replace("Intended socket fact.", "Current human fact.");
    assert!(current.contains("Current human fact."));
    fs::write(path, &current).unwrap();
    write_operations::recover_pending(&mut conn).unwrap();

    let detail = invoke("memory_get", json!({ "memory_id": note.id }));
    assert!(detail.get("error").is_none(), "{detail}");
    let conflict = &detail["result"]["recovery_conflicts"][0];
    assert_eq!(conflict["operation_id"], "socket-recovery");
    assert!(conflict["resolution_token"].as_str().is_some());
    let reference = &detail["result"]["memory"]["read_ref"];
    let payload = json!({
        "operation_id": conflict["operation_id"],
        "resolution_token": conflict["resolution_token"], "read_ref": reference,
    });

    let mut unexpected = payload.clone();
    unexpected["unexpected"] = json!(true);
    let malformed = invoke("memory_conflict_resolve", unexpected);
    assert_eq!(malformed["error"]["code"], "invalid_frame");
    assert_eq!(
        malformed["error"]["detail"]["service_error"]["code"], "invalid_request",
        "The native resolution payload must reject unknown fields"
    );
    let mut stale = payload.clone();
    stale["resolution_token"] = json!("stale");
    assert_eq!(
        invoke("memory_conflict_resolve", stale)["error"]["code"],
        "conflict"
    );
    for _ in 0..2 {
        let resolved = invoke("memory_conflict_resolve", payload.clone());
        assert!(resolved.get("error").is_none(), "{resolved}");
        assert_eq!(resolved["result"], json!({ "resolved": true }));
    }
    assert_eq!(fs::read_to_string(path).unwrap(), current);
    let state: String = conn
        .query_row(
            "SELECT state FROM memory_write_operations WHERE operation_id='socket-recovery'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(state, "resolved");
    let refreshed = invoke("memory_get", json!({ "memory_id": note.id }));
    assert_eq!(refreshed["result"]["recovery_conflicts"], json!([]));
}
