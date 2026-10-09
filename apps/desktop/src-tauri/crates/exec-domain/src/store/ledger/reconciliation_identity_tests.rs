use super::*;

#[test]
fn native_reconciliation_never_schedules_unadmitted_codex_turn() {
    let store = store_with_open_turn();
    let candidates = store
        .turns_needing_native_reconciliation("user-1", "codex-1")
        .unwrap();
    assert!(
        candidates.is_empty(),
        "an unsent user turn has no native history to restore"
    );
}

#[test]
fn native_reconciliation_plan_keeps_persisted_native_turn_and_wire_identity() {
    let store = store_with_open_turn();
    store
        .connection
        .lock()
        .unwrap()
        .execute(
            "UPDATE conversation_turns SET native_turn_id='native-original-turn' WHERE id='turn-1'",
            [],
        )
        .unwrap();
    assert_eq!(
        store
            .turns_needing_native_reconciliation("user-1", "codex-1")
            .unwrap(),
        ["turn-1"]
    );
    let plan = store
        .begin_native_reconciliation("user-1", "codex-1", "turn-1")
        .unwrap();
    assert_eq!(plan.native_turn_id.as_deref(), Some("native-original-turn"));
    let request = crate::harness_host::protocol::SessionReconcileRequest {
        op: "session.reconcile".into(),
        session_id: "codex-1".into(),
        exec_turn_id: "turn-1".into(),
        native_turn_id: plan.native_turn_id,
        reason: crate::harness_host::protocol::SessionReconcileRequestReason::HostRestart,
    };
    let wire = serde_json::to_value(request).unwrap();
    assert_eq!(wire["execTurnId"], "turn-1");
    assert_eq!(wire["nativeTurnId"], "native-original-turn");
}
