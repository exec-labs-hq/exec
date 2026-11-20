use super::*;
use std::sync::atomic::Ordering;

async fn configured() -> super::super::session_send_fixture::Fixture {
    let f = super::super::session_send_fixture::fixture(false);
    f.runtime.store.lock_connection().unwrap().execute_batch(
        "UPDATE threads SET kind='task',repository_id=NULL,branch='' WHERE id='thread-1';\
         UPDATE conversations SET purpose='personal',title='Research',bot_description='Cite evidence.',\
           bot_appearance='mint',title_source='user' WHERE id='conversation-1';"
    ).unwrap();
    f.runtime
        .store
        .set_harness_enabled("user-1", "copilot", true, 1)
        .unwrap();
    f
}

fn request() -> PersonalEngineUpdate {
    PersonalEngineUpdate {
        conversation_id: "conversation-1".into(),
        harness_id: "copilot".into(),
        model_id: Some("chosen".into()),
    }
}

fn inventory() -> HarnessResponse {
    serde_json::from_value(serde_json::json!({"op":"inventory.result","items":[{
        "harnessId":"copilot","displayName":"Copilot","tier":"A","detected":true,"readiness":"ready", "adapterVersion":"test","configuration":[],
        "capabilities":{"authentication":"both","modelSelection":"new_session","commandDiscovery":"dynamic",
        "executableCommands":true,"approvals":"native_interactive","persistentSessions":false,"interrupt":true,
        "questions":true,"pluginsOrExtensions":true,"terminalAssistantContract":"required","nativeReconciliation":"full"},
        "models":[{"id":"chosen","displayName":"Chosen","isDefault":true}]
    }]})).unwrap()
}

#[tokio::test]
async fn selecting_another_engine_closes_the_old_attachment_and_preserves_one_bot() {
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
    let before = f
        .runtime
        .store
        .personal_identity("user-1", "conversation-1")
        .unwrap();
    let result = update(f.runtime.clone(), "user-1".into(), request())
        .await
        .unwrap();
    assert!(result.ok);
    let after = result.identity.unwrap();
    assert_eq!(after.conversation_id, before.conversation_id);
    assert_eq!(after.title, before.title);
    assert_eq!(after.appearance, before.appearance);
    assert_eq!(after.description, before.description);
    assert_eq!(after.harness_id, "copilot");
    assert_eq!(after.model_id.as_deref(), Some("chosen"));
    assert_eq!(count.load(Ordering::SeqCst), 2);
    assert!(f.runtime.current_session_ids("user-1").unwrap().is_empty());
    let binding = f
        .runtime
        .store
        .conversation_binding("user-1", "conversation-1")
        .unwrap()
        .unwrap();
    assert_eq!(binding.state, "idle");
    assert!(binding.adapter_version.is_none());
}

#[tokio::test]
async fn a_send_claim_refuses_a_switch_before_closing_or_updating_anything() {
    let f = configured().await;
    let _claim = f
        .runtime
        .claim_send("user-1", "conversation-1")
        .await
        .unwrap();
    let error = update(f.runtime.clone(), "user-1".into(), request())
        .await
        .unwrap_err();
    assert_eq!(error.code, "bot_busy");
    assert_eq!(f.count.load(Ordering::SeqCst), 0);
    assert_eq!(
        f.runtime
            .store
            .personal_identity("user-1", "conversation-1")
            .unwrap()
            .harness_id,
        "codex"
    );
}

#[tokio::test]
async fn personal_engine_switch_requires_settlement_of_a_turn_after_host_retirement() {
    let f = configured().await;
    super::super::session_send_request_tests::send(
        &f,
        super::super::session_send_request_tests::input(),
    )
    .await
    .unwrap();
    super::super::session_send_request_tests::host_finishes_the_turn(&f);
    assert!(
        !f.runtime.has_active_turn("user-1", "conversation-1"),
        "the Host retired its turn while durable delivery remains unsettled"
    );
    let error = update(f.runtime.clone(), "user-1".into(), request())
        .await
        .unwrap_err();
    assert_eq!(error.code, "bot_busy");
    assert_eq!(
        f.count.load(Ordering::SeqCst),
        1,
        "no inventory/close request may follow the accepted send"
    );
    assert_eq!(
        f.runtime
            .store
            .personal_identity("user-1", "conversation-1")
            .unwrap()
            .harness_id,
        "codex"
    );
}

#[tokio::test]
async fn same_value_and_foreign_updates_do_not_close_or_start_an_agent() {
    let f = configured().await;
    let mut same = request();
    same.harness_id = "codex".into();
    same.model_id = None;
    assert!(
        update(f.runtime.clone(), "user-1".into(), same)
            .await
            .unwrap()
            .ok
    );
    assert!(
        !update(f.runtime.clone(), "other".into(), request())
            .await
            .unwrap()
            .ok
    );
    assert_eq!(f.count.load(Ordering::SeqCst), 0);
}

#[tokio::test]
async fn a_failed_close_keeps_the_previous_selection_and_history() {
    let f = configured().await;
    let (bridge, _) = crate::harness_host::bridge::scripted_response_bridge(vec![
        Ok(inventory()),
        Err(crate::harness_host::protocol::HarnessFailure {
            code: crate::harness_host::protocol::HarnessFailureCode::InternalError,
            message: "Still stopping".into(),
            retryable: true,
        }),
    ]);
    *f.runtime.state.lock().unwrap() = RuntimeState::Running {
        user_id: "user-1".into(),
        bridge,
    };
    assert!(update(f.runtime.clone(), "user-1".into(), request())
        .await
        .is_err());
    assert_eq!(
        f.runtime
            .store
            .personal_identity("user-1", "conversation-1")
            .unwrap()
            .harness_id,
        "codex"
    );
}

#[tokio::test]
async fn personal_engine_model_only_change_keeps_one_bot_and_uses_the_selected_model() {
    let f = configured().await;
    f.runtime
        .store
        .set_harness_enabled("user-1", "codex", true, 1)
        .unwrap();
    let mut value = serde_json::to_value(inventory()).unwrap();
    value["items"][0]["harnessId"] = "codex".into();
    let (bridge, count) = crate::harness_host::bridge::scripted_response_bridge(vec![
        Ok(serde_json::from_value(value).unwrap()),
        Ok(HarnessResponse::AcknowledgedResult(AcknowledgedResult {
            op: "acknowledged".into(),
            session_id: Some("conversation-1".into()),
        })),
    ]);
    *f.runtime.state.lock().unwrap() = RuntimeState::Running {
        user_id: "user-1".into(),
        bridge,
    };
    let mut selected = request();
    selected.harness_id = "codex".into();
    let updated = update(f.runtime.clone(), "user-1".into(), selected)
        .await
        .unwrap()
        .identity
        .unwrap();
    assert_eq!(updated.conversation_id, "conversation-1");
    assert_eq!(updated.harness_id, "codex");
    assert_eq!(updated.model_id.as_deref(), Some("chosen"));
    assert_eq!(count.load(Ordering::SeqCst), 2);
}
