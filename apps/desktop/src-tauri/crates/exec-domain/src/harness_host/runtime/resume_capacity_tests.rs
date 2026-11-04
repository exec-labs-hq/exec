//! A full Host refuses `session.resume` without creating anything, so the chat stays resumable.
use super::*;
use crate::harness_host::protocol::{HarnessFailure, HarnessFailureCode};
use crate::store::orchestration::message_fixture::{swarm, NOW};

const CHAT: &str = "conversation-1";

fn failure(code: HarnessFailureCode) -> Result<HarnessResponse, HarnessFailure> {
    Err(HarnessFailure {
        code,
        message: "refused".into(),
        retryable: true,
    })
}

fn ready() -> HarnessResponse {
    HarnessResponse::SessionReadyResult(
        serde_json::from_value(serde_json::json!({"op":"session.ready","reused":false,
        "binding":{"sessionId":CHAT,"threadId":"thread-1","harnessId":"codex","nativeSessionId":"native-1",
            "modelId":null,"worktreePath":"/tmp","adapterVersion":"test","bindingGeneration":1,"phase":"ready"},
        "capabilities":{"authentication":"both","modelSelection":"new_session","commandDiscovery":"dynamic",
            "executableCommands":true,"approvals":"native_interactive","persistentSessions":true,"interrupt":true,
            "questions":true,"pluginsOrExtensions":true,"terminalAssistantContract":"required","nativeReconciliation":"full"},
        "models":[],"commands":[]}))
        .unwrap(),
    )
}

struct Fixture {
    runtime: Arc<HarnessHostRuntime>,
    tasks: Arc<TaskService>,
    store: Arc<Store>,
    ops: Arc<std::sync::Mutex<Vec<(String, String)>>>,
    _root: tempfile::TempDir,
}

/// A detached idle chat, as the idle reaper leaves one: durable native id, no live session.
fn fixture(responses: Vec<Result<HarnessResponse, HarnessFailure>>) -> Fixture {
    let s = swarm();
    s.store
        .bind_native_session(BindNativeSession {
            user_id: "user-1",
            conversation_id: CHAT,
            native_session_id: Some("native-1"),
            selected_model_id: None,
            adapter_version: Some("test"),
            binding_generation: 1,
            terminal_assistant_contract: "required",
            native_reconciliation: "full",
            now: NOW / 1000,
        })
        .unwrap();
    let root = tempfile::tempdir().unwrap();
    let runtime = Arc::new(HarnessHostRuntime::new(
        s.store.clone(),
        root.path().join("artifacts"),
        None,
        "test".into(),
    ));
    let (bridge, _, ops) = crate::harness_host::bridge::scripted_recording_bridge(responses);
    *runtime.state.lock().unwrap() = RuntimeState::Running {
        user_id: "user-1".into(),
        bridge,
    };
    let tasks = Arc::new(TaskService::new(root.path().join("tasks")).unwrap());
    Fixture {
        runtime,
        tasks,
        store: s.store,
        ops,
        _root: root,
    }
}

fn state(f: &Fixture) -> (String, Option<String>) {
    f.store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT state, native_session_id FROM conversations WHERE id=?1",
            [CHAT],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap()
}

async fn resume(f: &Fixture) -> Result<SessionReadyResult, ServiceError> {
    resume_harness_session(
        f.runtime.clone(),
        f.tasks.clone(),
        "user-1".into(),
        CHAT.into(),
        None,
    )
    .await
}

fn ops(f: &Fixture) -> Vec<String> {
    f.ops.lock().unwrap().iter().map(|o| o.1.clone()).collect()
}

#[tokio::test]
async fn a_capacity_refusal_keeps_the_chat_resumable_and_the_next_resume_succeeds() {
    let f = fixture(vec![
        failure(HarnessFailureCode::CapacityExhausted),
        Ok(ready()),
    ]);
    let before = state(&f);
    let error = resume(&f).await.unwrap_err();
    assert_eq!(error.code, HARNESS_CAPACITY_CODE);
    assert_eq!(
        state(&f),
        before,
        "no state change and no native binding loss"
    );
    assert_eq!(
        ops(&f),
        ["session.resume"],
        "nothing was created, so nothing is closed"
    );
    resume(&f)
        .await
        .expect("the same chat resumes once room frees");
    assert_eq!(ops(&f), ["session.resume", "session.resume"]);
    assert_eq!(state(&f).1.as_deref(), Some("native-1"));
}

#[tokio::test]
async fn any_other_refusal_still_fails_the_conversation() {
    let f = fixture(vec![failure(HarnessFailureCode::InternalError)]);
    resume(&f).await.unwrap_err();
    assert_eq!(state(&f).0, "failed");
}

#[tokio::test]
async fn a_stop_that_landed_during_a_capacity_refusal_is_not_overwritten() {
    let f = fixture(vec![failure(HarnessFailureCode::CapacityExhausted)]);
    f.store
        .set_conversation_state("user-1", CHAT, ConversationState::Failed, NOW / 1000)
        .unwrap();
    resume(&f).await.unwrap_err();
    assert_eq!(state(&f).0, "failed");
    assert_eq!(ops(&f), ["session.resume"]);
}
