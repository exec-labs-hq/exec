use super::*;
use exec_mcp_hub::{ConversationScope, Principal, Provider, ToolCall};
use exec_mcp_protocol::tool::{ErrorCode, ToolOutcome};
use std::time::{Duration, Instant};

fn call(computer: &ComputerManager, chat: &str, tool: &str, arguments: Value) -> ToolOutcome {
    computer.call(ToolCall {
        call_id: "call-1".into(),
        session: format!("session-{chat}"),
        tool: tool.into(),
        principal: Principal::Conversation(ConversationScope {
            user_id: "user-1".into(),
            thread_id: "thread-1".into(),
            conversation_id: chat.into(),
            run_id: None,
            orchestration: Default::default(),
            capability_id: "test-capability".into(),
        }),
        arguments,
        deadline: Instant::now() + Duration::from_secs(1),
    })
}

fn fake_display(root: &Path) -> Arc<ComputerManager> {
    let computer = ComputerManager::new(root);
    {
        let mut state = computer.inner.lock().unwrap();
        state.opt_in_enabled = true;
        // A sentinel outside the private range makes any unexpected helper call
        // fail before starting a process.
        state.xvfb = Some(PrivateXvfb {
            display: ":0".into(),
            xauthority: root.join("unused"),
            home: tempfile::tempdir_in(root).unwrap(),
            child: None,
            pid: None,
            app_child: None,
            _app_profile: None,
        });
    }
    computer
}

#[test]
fn foreign_chat_is_refused_before_input_and_capture() {
    let directory = tempfile::tempdir().unwrap();
    let computer = fake_display(directory.path());
    computer.inner.lock().unwrap().owner = Some(DisplayOwner {
        user_id: "user-1".into(),
        conversation_id: "owner".into(),
    });

    for tool in [
        "computer_frame",
        "computer_click",
        "computer_type",
        "computer_key",
    ] {
        let error = call(&computer, "other", tool, json!({})).unwrap_err();
        assert_eq!(error.code, ErrorCode::NotAllowed);
        assert_eq!(error.message, "Another chat owns Computer use.");
    }
}

#[test]
fn unlisted_application_is_refused_before_preparing_any_display() {
    let directory = tempfile::tempdir().unwrap();
    let computer = fake_display(directory.path());
    let error = call(
        &computer,
        "owner",
        "computer_open",
        json!({"app":"unlisted-app"}),
    )
    .unwrap_err();
    assert_eq!(error.code, ErrorCode::NotAllowed);
    assert_eq!(
        error.message,
        "That application cannot be opened with Computer use."
    );
}

#[test]
fn only_the_owning_account_can_take_over_or_stop_and_frames_are_retired() {
    let directory = tempfile::tempdir().unwrap();
    let computer = fake_display(directory.path());
    {
        let mut state = computer.inner.lock().unwrap();
        state.owner = Some(DisplayOwner {
            user_id: "user-1".into(),
            conversation_id: "owner".into(),
        });
        state.last_frame_png = Some(vec![1, 2, 3]);
    }
    assert!(computer
        .public_state_for_user("user-1", Some("other"), true)
        .is_err());
    assert!(computer
        .public_state_for_user("user-1", Some("owner"), true)
        .unwrap()["screenshotBase64"]
        .is_string());
    assert!(computer
        .handle_action("user-2", None, "computer_stop", &json!({}))
        .is_err());

    computer
        .handle_action("user-1", None, "computer_takeover", &json!({}))
        .unwrap();
    assert!(computer
        .public_state_for_user("user-1", None, true)
        .unwrap()["screenshotBase64"]
        .is_string());
    let denied = call(&computer, "owner", "computer_frame", json!({})).unwrap_err();
    assert_eq!(denied.code, ErrorCode::NotAllowed);

    computer
        .handle_action("user-1", None, "computer_stop", &json!({}))
        .unwrap();
    let state = computer
        .public_state_for_user("user-1", None, true)
        .unwrap();
    assert_eq!(state["active"], false);
    assert!(state["screenshotBase64"].is_null());
}

#[test]
fn deferred_lease_retirement_drops_only_the_captured_private_display() {
    let directory = tempfile::tempdir().unwrap();
    let computer = fake_display(directory.path());
    computer.inner.lock().unwrap().owner = Some(DisplayOwner {
        user_id: "old-owner".into(),
        conversation_id: "old-chat".into(),
    });

    computer.prepare_account_retirement("unrelated")();
    assert_eq!(computer.public_state(false)["active"], true);

    let stop = computer.prepare_account_retirement("old-owner");
    assert_eq!(computer.public_state(false)["active"], false);
    let next = fake_display(directory.path());
    {
        let mut state = computer.inner.lock().unwrap();
        state.xvfb = next.inner.lock().unwrap().xvfb.take();
        state.owner = Some(DisplayOwner {
            user_id: "next-owner".into(),
            conversation_id: "next-chat".into(),
        });
    }
    stop();
    assert_eq!(
        computer
            .public_state_for_user("next-owner", None, false)
            .unwrap()["active"],
        true
    );
}
