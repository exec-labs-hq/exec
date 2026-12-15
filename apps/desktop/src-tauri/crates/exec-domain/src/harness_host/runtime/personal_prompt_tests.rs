use super::*;

fn fixture() -> (Store, tempfile::TempDir, std::path::PathBuf) {
    let temp = tempfile::tempdir().unwrap();
    let folder = temp.path().join("work_scopes").join("thread-1");
    std::fs::create_dir_all(&folder).unwrap();
    let store = crate::store::tests::store_with_conversation();
    store
        .lock_connection()
        .unwrap()
        .execute_batch(&format!(
            "UPDATE conversations SET purpose='personal',title='Research',bot_description='Cite sources.' WHERE id='conversation-1';
             UPDATE threads SET kind='task',repository_id=NULL,branch='',worktree_path='{}' WHERE id='thread-1';",
            folder.display()
        ))
        .unwrap();
    (store, temp, folder)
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
        HarnessRequest::SessionInjectRequest(inject) => inject.text,
        _ => panic!("expected a message"),
    }
}

#[test]
fn personal_context_injects_saved_profile_updates_immediately_and_writes_no_files() {
    let (store, _temp, folder) = fixture();
    let request = send("conversation-1", "Find the release date.");
    let original = serde_json::to_value(&request).unwrap();
    let updated = serde_json::to_value(apply(&store, "user-1", request).unwrap()).unwrap();
    let first_text = updated["text"].as_str().unwrap();
    assert!(first_text.contains("<exec_bot_context>"));
    assert!(first_text.contains("\"name\":\"Research\""));
    assert!(first_text.contains("\"instructions\":\"Cite sources.\""));
    assert!(first_text.ends_with("Find the release date."));
    assert_eq!(updated["execTurnId"], original["execTurnId"]);
    assert!(!folder.join("AGENTS.md").exists());
    assert!(!folder.join("CLAUDE.md").exists());

    let patch =
        serde_json::from_value(serde_json::json!({"description":"Compare primary sources."}))
            .unwrap();
    store
        .update_personal_identity("user-1", "conversation-1", patch)
        .unwrap();
    let second = apply(&store, "user-1", send("conversation-1", "Next question")).unwrap();
    let second_text = text(second);
    assert!(second_text.contains("<exec_bot_context>"));
    assert!(second_text.contains("\"name\":\"Research\""));
    assert!(second_text.contains("\"instructions\":\"Compare primary sources.\""));
    assert!(second_text.ends_with("Next question"));
    assert!(!folder.join("AGENTS.md").exists());
    assert!(!folder.join("CLAUDE.md").exists());
}

#[test]
fn steering_preserves_its_message_and_turn_identity_while_receiving_bot_context() {
    let (store, _temp, folder) = fixture();
    let request: HarnessRequest = serde_json::from_value(serde_json::json!({
        "op":"session.inject", "sessionId":"conversation-1", "text":"Use the primary source.",
        "messageId":"steer-a", "expectedTurnId":"turn-a", "interrupt":false,
    }))
    .unwrap();
    let applied = serde_json::to_value(apply(&store, "user-1", request).unwrap()).unwrap();
    let body = applied["text"].as_str().unwrap();
    assert_eq!(applied["messageId"], "steer-a");
    assert_eq!(applied["expectedTurnId"], "turn-a");
    assert!(body.contains("<exec_bot_context>"));
    assert!(body.contains("Research"));
    assert!(body.ends_with("Use the primary source."));
    assert!(!folder.join("AGENTS.md").exists());
}

#[test]
fn native_context_cannot_push_a_user_request_past_the_shared_payload_bound() {
    let (store, _temp, _folder) = fixture();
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
fn foreign_and_project_conversations_never_receive_personal_profile_context() {
    let (store, _temp, folder) = fixture();
    assert_eq!(
        text(apply(&store, "other", send("conversation-1", "Hello")).unwrap()),
        "Hello"
    );
    assert!(!folder.join("AGENTS.md").exists());
    store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE conversations SET purpose=NULL, bot_description='' WHERE id='conversation-1'",
            [],
        )
        .unwrap();
    assert_eq!(
        text(apply(&store, "user-1", send("conversation-1", "Hello")).unwrap()),
        "Hello"
    );
    assert!(!folder.join("AGENTS.md").exists());
}

#[test]
fn switched_project_conversation_receives_conversation_history_handoff_and_respects_bound() {
    let store = crate::store::tests::store_with_conversation();
    store
        .append_item(AppendItem {
            id: "u1",
            conversation_id: "conversation-1",
            user_id: "user-1",
            source: ItemSource::User,
            kind: ItemKind::UserMessage,
            native_event_id: None,
            turn_id: None,
            parent_item_id: None,
            content_origin: ContentOrigin::HumanProvided,
            rights_basis: "user_authored",
            text_content: Some("Prior project context"),
            payload_json: None,
            now: 1,
        })
        .unwrap();
    store
        .update_conversation_engine("user-1", "conversation-1", "copilot", None, 2)
        .unwrap();

    let applied = text(apply(&store, "user-1", send("conversation-1", "Continue")).unwrap());
    assert!(applied.contains("<exec_conversation_history>"));
    assert!(applied.contains("Prior project context"));
    assert!(applied.ends_with("User request:\nContinue"));

    let oversized = send(
        "conversation-1",
        &"x".repeat(crate::store::ledger::MAX_TEXT_BYTES),
    );
    assert_eq!(
        apply(&store, "user-1", oversized).unwrap_err().code,
        "task_too_large"
    );
}
