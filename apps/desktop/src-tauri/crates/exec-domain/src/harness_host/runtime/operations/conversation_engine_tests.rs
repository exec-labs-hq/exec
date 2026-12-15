use super::*;
use std::sync::atomic::Ordering;

async fn configured() -> super::super::session_send_fixture::Fixture {
    let f = super::super::session_send_fixture::fixture(false);
    f.runtime
        .store
        .set_harness_enabled("user-1", "copilot", true, 1)
        .unwrap();
    f
}

fn request() -> ConversationEngineUpdate {
    ConversationEngineUpdate {
        conversation_id: "conversation-1".into(),
        harness_id: "copilot".into(),
        model_id: Some("chosen".into()),
    }
}

fn inventory() -> HarnessResponse {
    serde_json::from_value(serde_json::json!({"op":"inventory.result","items":[{
        "harnessId":"copilot","displayName":"Copilot","tier":"A","detected":true,"readiness":"ready","adapterVersion":"test","configuration":[],
        "capabilities":{"authentication":"both","modelSelection":"new_session","commandDiscovery":"dynamic",
        "executableCommands":true,"approvals":"native_interactive","persistentSessions":false,"interrupt":true,
        "questions":true,"pluginsOrExtensions":true,"terminalAssistantContract":"required","nativeReconciliation":"full"},
        "models":[{"id":"chosen","displayName":"Chosen","isDefault":true}]
    }]})).unwrap()
}

#[tokio::test]
async fn project_engine_switch_closes_old_session_and_returns_updated_binding() {
    let f = configured().await;
    let (bridge, count) = crate::harness_host::bridge::scripted_response_bridge(vec![
        Ok(inventory()),
        Ok(HarnessResponse::AcknowledgedResult(AcknowledgedResult {
            op: "acknowledged".into(),
            session_id: Some("conversation-1".into()),
        })),
    ]);
    *f.runtime.state.lock().unwrap() = RuntimeState::Running {
        user_id: "user-1".into(),
        bridge,
    };
    let updated = update(f.runtime.clone(), "user-1".into(), request())
        .await
        .unwrap();
    assert_eq!(updated.id, "conversation-1");
    assert_eq!(updated.harness_id, "copilot");
    assert_eq!(updated.selected_model_id.as_deref(), Some("chosen"));
    assert!(updated.native_session_id.is_none());
    assert!(updated.adapter_version.is_none());
    assert_eq!(updated.state, "idle");
    assert_eq!(count.load(Ordering::SeqCst), 2);
    assert!(f.runtime.current_session_ids("user-1").unwrap().is_empty());
}

#[tokio::test]
async fn project_engine_switch_refuses_while_send_claimed_or_turn_open() {
    let f = configured().await;
    let _claim = f
        .runtime
        .claim_send("user-1", "conversation-1")
        .await
        .unwrap();
    let error = update(f.runtime.clone(), "user-1".into(), request())
        .await
        .unwrap_err();
    assert_eq!(error.code, "conversation_busy");
    assert!(error.retryable);
    assert_eq!(f.count.load(Ordering::SeqCst), 0);
}

#[tokio::test]
async fn project_engine_same_value_with_live_session_is_noop_and_foreign_is_rejected() {
    let f = configured().await;
    f.runtime
        .store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE conversations SET native_session_id = 'native-1' WHERE id = 'conversation-1'",
            [],
        )
        .unwrap();
    let same = ConversationEngineUpdate {
        conversation_id: "conversation-1".into(),
        harness_id: "codex".into(),
        model_id: None,
    };
    let current = update(f.runtime.clone(), "user-1".into(), same)
        .await
        .unwrap();
    assert_eq!(current.harness_id, "codex");
    assert!(update(f.runtime.clone(), "other".into(), request())
        .await
        .is_err());
    assert_eq!(f.count.load(Ordering::SeqCst), 0);
}
