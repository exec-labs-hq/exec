use super::*;

fn fixture() -> Store {
    let store = crate::store::tests::store_with_conversation();
    store.lock_connection().unwrap().execute_batch(
        "UPDATE conversations SET purpose='personal',title='Research' WHERE id='conversation-1';
         UPDATE threads SET kind='task',repository_id=NULL,branch='' WHERE id='thread-1';"
    ).unwrap();
    store
}

fn send(id: &str, text: &str) -> HarnessRequest {
    serde_json::from_value(serde_json::json!({
        "op":"session.send", "sessionId":id, "execTurnId":"turn-a", "text":text
    }))
    .unwrap()
}

fn text(request: HarnessRequest) -> String {
    match request {
        HarnessRequest::SessionSendRequest(send) => send.text,
        _ => panic!("expected send"),
    }
}

#[test]
fn personal_context_uses_latest_owned_profile_and_preserves_the_original_request() {
    let store = fixture();
    let update = serde_json::from_value(
        serde_json::json!({"title":"Research","description":"Cite sources."}),
    )
    .unwrap();
    store
        .update_personal_identity("user-1", "conversation-1", update)
        .unwrap();
    let request = send("conversation-1", "Find the release date.");
    let original = serde_json::to_value(&request).unwrap();
    let updated = apply(&store, "user-1", request).unwrap();
    let updated = serde_json::to_value(updated).unwrap();
    assert!(updated["text"]
        .as_str()
        .unwrap()
        .contains("\"name\":\"Research\""));
    assert!(updated["text"].as_str().unwrap().contains("Cite sources."));
    assert!(updated["text"]
        .as_str()
        .unwrap()
        .ends_with("Find the release date."));
    assert_eq!(updated["execTurnId"], original["execTurnId"]);
    let update =
        serde_json::from_value(serde_json::json!({"description":"Compare primary sources."}))
            .unwrap();
    store
        .update_personal_identity("user-1", "conversation-1", update)
        .unwrap();
    assert!(
        text(apply(&store, "user-1", send("conversation-1", "Next question")).unwrap())
            .contains("Compare primary sources.")
    );
}

#[test]
fn foreign_and_project_conversations_never_receive_personal_profile_context() {
    let store = fixture();
    assert_eq!(
        text(apply(&store, "other", send("conversation-1", "Hello")).unwrap()),
        "Hello"
    );
    store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE conversations SET purpose=NULL WHERE id='conversation-1'",
            [],
        )
        .unwrap();
    assert_eq!(
        text(apply(&store, "user-1", send("conversation-1", "Hello")).unwrap()),
        "Hello"
    );
}

#[test]
fn native_context_cannot_push_a_user_request_past_the_shared_payload_bound() {
    let store = fixture();
    let request = send(
        "conversation-1",
        &"x".repeat(crate::store::ledger::MAX_TEXT_BYTES),
    );
    assert_eq!(
        apply(&store, "user-1", request).unwrap_err().code,
        "task_too_large"
    );
}

#[test]
fn steering_preserves_its_message_and_turn_identity_while_receiving_bot_context() {
    let store = fixture();
    let request: HarnessRequest = serde_json::from_value(serde_json::json!({
        "op":"session.inject", "sessionId":"conversation-1", "text":"Use the primary source.",
        "messageId":"steer-a", "expectedTurnId":"turn-a", "interrupt":false,
    }))
    .unwrap();
    let applied = serde_json::to_value(apply(&store, "user-1", request).unwrap()).unwrap();
    assert_eq!(applied["messageId"], "steer-a");
    assert_eq!(applied["expectedTurnId"], "turn-a");
    assert!(applied["text"].as_str().unwrap().contains("Research"));
    assert!(applied["text"]
        .as_str()
        .unwrap()
        .ends_with("Use the primary source."));
}
