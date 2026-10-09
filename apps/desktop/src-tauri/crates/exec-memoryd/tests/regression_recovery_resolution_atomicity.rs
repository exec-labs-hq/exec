//! A failed resolution decision retains recoverable bytes and retries exactly once.
use exec_memory_protocol::{Actor, MemoryProtocolError, Via};
use exec_memoryd::db::{queries_memory as memories, write_operations, write_resolution};

#[path = "support/recovery_resolution.rs"]
mod support;
use support::{
    assert_preserved, draft, edit, external_edit, memory_v2, state, stop_receipts, token,
};

#[test]
fn audit_failure_rolls_back_resolution_and_exact_retry_commits_once() {
    let mut conn = memory_v2::migrated_database();
    let original = memories::create(
        &conn,
        &draft(None, "Original fact."),
        &Actor::user(),
        Via::Ui,
        None,
        None,
    )
    .unwrap();
    let original_bytes = std::fs::read(original.path.as_ref().unwrap()).unwrap();
    stop_receipts(&conn);
    assert!(edit(&conn, &original, "Intended fact.", "resolve-atomic").is_err());
    conn.execute_batch("DROP TRIGGER stop_receipt").unwrap();
    let intended_bytes = std::fs::read(original.path.as_ref().unwrap()).unwrap();
    let selected_bytes = external_edit(&original, "Intended fact.", "Human fact.");
    write_operations::recover_pending(&mut conn).unwrap();
    let current = memories::get_memory(&conn, &original.id, None).unwrap();
    let checked = token(&conn, &current, "resolve-atomic");
    conn.execute_batch(
        "CREATE TRIGGER stop_resolution_audit BEFORE INSERT ON memory_audit_events
         WHEN NEW.action='recovery_resolved'
         BEGIN SELECT RAISE(ABORT,'injected resolution audit failure'); END;",
    )
    .unwrap();

    assert!(write_resolution::keep_current(
        &conn,
        "resolve-atomic",
        &checked,
        current.read_ref.as_ref().unwrap()
    )
    .is_err());
    assert_eq!(state(&conn, "resolve-atomic"), "conflict");
    let audit_count = || -> i64 {
        conn.query_row(
            "SELECT COUNT(*) FROM memory_audit_events WHERE action='recovery_resolved'",
            [],
            |row| row.get(0),
        )
        .unwrap()
    };
    assert_eq!(audit_count(), 0);
    assert_eq!(
        std::fs::read(current.path.as_ref().unwrap()).unwrap(),
        selected_bytes
    );
    for bytes in [&original_bytes, &intended_bytes, &selected_bytes] {
        assert_preserved(&conn, "resolve-atomic:step:0", bytes);
    }
    assert!(matches!(
        edit(&conn, &current, "Blocked fact.", "still-blocked"),
        Err(MemoryProtocolError::Conflict(_))
    ));
    conn.execute_batch("DROP TRIGGER stop_resolution_audit")
        .unwrap();

    for _ in 0..2 {
        write_resolution::keep_current(
            &conn,
            "resolve-atomic",
            &checked,
            current.read_ref.as_ref().unwrap(),
        )
        .unwrap();
    }
    assert_eq!(state(&conn, "resolve-atomic"), "resolved");
    assert_eq!(audit_count(), 1);
    for bytes in [&original_bytes, &intended_bytes, &selected_bytes] {
        assert_preserved(&conn, "resolve-atomic:step:0", bytes);
    }
    assert!(write_operations::receipt(&conn, "resolve-atomic")
        .unwrap()
        .is_none());
}
