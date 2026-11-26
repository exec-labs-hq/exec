//! A person's approval goes through the real send, ledger, and Host attachment path.

use super::*;
use crate::harness_host::bridge::scripted_recording_bridge;
use crate::harness_host::runtime::operations::session_send::{
    harness_session_send, SessionSendContext, SessionSendInput,
};

const CHAT: &str = "conversation-1";

fn acknowledged() -> HarnessResponse {
    HarnessResponse::AcknowledgedResult(AcknowledgedResult {
        op: "acknowledged".into(),
        session_id: Some(CHAT.into()),
    })
}

fn ready(worktree: &Path, generation: i64) -> SessionReadyResult {
    serde_json::from_value(serde_json::json!({
        "op": "session.ready", "reused": false,
        "binding": {"sessionId": CHAT, "threadId": "thread-1", "harnessId": "pi",
            "nativeSessionId": "native-pi-session", "worktreePath": worktree,
            "modelId": null, "adapterVersion": "test", "bindingGeneration": generation, "phase": "ready"},
        "capabilities": {"authentication": "both", "modelSelection": "new_session",
            "commandDiscovery": "dynamic", "executableCommands": true, "approvals": "native_interactive",
            "persistentSessions": true, "interrupt": true, "questions": true, "pluginsOrExtensions": true,
            "terminalAssistantContract": "required", "nativeReconciliation": "full"},
        "models": [], "commands": []
    })).unwrap()
}

async fn plan_chat(worktree: &Path, status: &str) -> Arc<HarnessHostRuntime> {
    let runtime = runtime_with_chat(worktree);
    let env = provision_planning_environment(
        &runtime,
        "user-1",
        "thread-1",
        CHAT,
        "Make an Exec Editor launch film.",
    )
    .await
    .unwrap();
    let plan = Path::new(&env.directory).join("plan.md");
    std::fs::write(
        &plan,
        std::fs::read_to_string(&plan)
            .unwrap()
            .replace("status: drafting", &format!("status: {status}")),
    )
    .unwrap();
    runtime
        .store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE conversations SET harness_id='pi', native_session_id='native-pi-session',
           adapter_version='test', binding_generation=1, transcript_protocol='v2' WHERE id=?1",
            [CHAT],
        )
        .unwrap();
    runtime
        .store
        .lock_connection()
        .unwrap()
        .execute(
            "INSERT INTO user_mcp_conversations VALUES(?1, 'user-1')",
            [CHAT],
        )
        .unwrap();
    runtime
}

fn context(runtime: Arc<HarnessHostRuntime>, worktree: &Path) -> SessionSendContext {
    SessionSendContext {
        runtime,
        user_id: "user-1".into(),
        tasks: Arc::new(TaskService::new(worktree.join("tasks")).unwrap()),
        sessions: crate::agent_sessions::AgentSessionService::new(),
        native_caller: Some(UserMcpCaller::new(|| true)),
    }
}

fn input(text: &str, display_text: Option<&str>) -> SessionSendInput {
    SessionSendInput {
        conversation_id: CHAT.into(),
        text: text.into(),
        display_text: display_text.map(str::to_owned),
        pasted_text_attachments: None,
        effort: None,
        continuation_ticket: None,
        request_id: None,
        expected_harness_id: Some("pi".into()),
        expected_model_id: None,
        expected_binding_generation: Some(1),
    }
}

fn grants(runtime: &HarnessHostRuntime) -> i64 {
    runtime.store.lock_connection().unwrap().query_row(
        "SELECT COUNT(*) FROM mcp_conversation_capabilities WHERE conversation_id=?1 AND revoked_at_ms IS NULL",
        [CHAT], |row| row.get(0),
    ).unwrap()
}

#[tokio::test]
async fn plan_approval_rebinds_managed_tools_before_delivering_the_reply() {
    check_approval_delivery("planned", "approved").await;
    check_approval_delivery("building", "Yes, I'm approving this plan. Please continue.").await;
}

#[tokio::test]
async fn repeated_plan_approval_rebinds_before_delivering_the_follow_up() {
    check_approval_delivery(
        "building",
        "I'm approving it again. Can you please check now and continue building it?",
    )
    .await;
}

async fn check_approval_delivery(status: &str, message: &str) {
    let worktree = tempfile::tempdir().unwrap();
    let runtime = plan_chat(worktree.path(), status).await;
    let (bridge, _, requests) = scripted_recording_bridge(vec![
        Ok(acknowledged()),
        Ok(HarnessResponse::SessionReadyResult(ready(
            worktree.path(),
            2,
        ))),
        Ok(acknowledged()),
    ]);
    bridge.remember_durable_ready(&ready(worktree.path(), 1));
    *runtime.state.lock().unwrap() = RuntimeState::Running {
        user_id: "user-1".into(),
        bridge,
    };
    assert_eq!(grants(&runtime), 0);

    harness_session_send(
        context(runtime.clone(), worktree.path()),
        input(message, None),
    )
    .await
    .unwrap();

    let operations = requests.lock().unwrap();
    assert_eq!(
        operations
            .iter()
            .map(|(_, op)| op.as_str())
            .collect::<Vec<_>>(),
        ["session.close", "session.resume", "session.send"],
        "approval must reattach the Plan-mode chat before the agent receives it"
    );
    assert_eq!(grants(&runtime), 1);
}

#[tokio::test]
async fn a_building_plan_and_mismatched_approval_text_cannot_grant_tools() {
    let worktree = tempfile::tempdir().unwrap();
    let runtime = plan_chat(worktree.path(), "building").await;
    let (bridge, _, requests) = scripted_recording_bridge(vec![Ok(acknowledged())]);
    bridge.remember_durable_ready(&ready(worktree.path(), 1));
    *runtime.state.lock().unwrap() = RuntimeState::Running {
        user_id: "user-1".into(),
        bridge,
    };

    harness_session_send(
        context(runtime.clone(), worktree.path()),
        input("approved", Some("Keep drafting")),
    )
    .await
    .unwrap();
    assert_eq!(requests.lock().unwrap()[0].1, "session.send");
    assert_eq!(requests.lock().unwrap().len(), 1);
    assert_eq!(grants(&runtime), 0);
}
