use super::*;
use crate::harness_host::runtime::operations::personal_bot::{self, PersonalBotCreate};
use std::sync::atomic::Ordering;

const CHAT: &str = "ad735498-c874-45fe-bb85-8887866342e7";

struct Fixture {
    store: Arc<Store>,
    tasks: Arc<TaskService>,
    root: tempfile::TempDir,
}

fn fixture() -> Fixture {
    let root = tempfile::tempdir().unwrap();
    let store = Arc::new(Store::open_in_memory().unwrap());
    store
        .lock_connection()
        .unwrap()
        .execute_batch(
            "INSERT INTO users(id,email,updated_at,last_seen_at)
           VALUES('user-1','one@example.com',1,1),('user-2','two@example.com',1,1);",
        )
        .unwrap();
    let tasks = Arc::new(TaskService::new(root.path().join("tasks")).unwrap());
    Fixture { store, tasks, root }
}

async fn configured() -> (Fixture, Arc<HarnessHostRuntime>) {
    let f = fixture();
    let runtime = Arc::new(HarnessHostRuntime::new(
        f.store.clone(),
        f.root.path().join("artifacts"),
        None,
        "test".into(),
    ));
    let result = personal_bot::create(
        runtime.clone(),
        f.tasks.clone(),
        "user-1".into(),
        PersonalBotCreate {
            conversation_id: CHAT.into(),
            harness_id: "codex".into(),
            model_id: None,
            title: "Research".into(),
            description: "Cite sources.".into(),
            appearance: "mint".into(),
        },
    )
    .await
    .unwrap();
    assert!(result.ok);
    (f, runtime)
}

fn ready(f: &Fixture) -> SessionReadyResult {
    let path = f
        .store
        .thread("user-1", CHAT)
        .unwrap()
        .unwrap()
        .worktree_path;
    serde_json::from_value(serde_json::json!({"op":"session.ready","reused":false,
        "binding":{"sessionId":CHAT,"threadId":CHAT,"harnessId":"codex","nativeSessionId":null,
            "modelId":null,"worktreePath":path,"adapterVersion":"test","bindingGeneration":1,"phase":"ready"},
        "capabilities":{"authentication":"both","modelSelection":"new_session","commandDiscovery":"dynamic",
            "executableCommands":true,"approvals":"native_interactive","persistentSessions":false,"interrupt":true,
            "questions":true,"pluginsOrExtensions":true,"terminalAssistantContract":"required","nativeReconciliation":"full"},
        "models":[],"commands":[]
    })).unwrap()
}

#[tokio::test]
async fn configured_bot_first_send_starts_once_and_a_concurrent_resume_reuses_the_attachment() {
    let (f, runtime) = configured().await;
    let (bridge, count) = crate::harness_host::bridge::scripted_response_bridge(vec![Ok(
        HarnessResponse::SessionReadyResult(ready(&f)),
    )]);
    *runtime.state.lock().unwrap() = RuntimeState::Running {
        user_id: "user-1".into(),
        bridge,
    };
    let resume = || {
        resume_harness_session_serialized(
            runtime.clone(),
            f.tasks.clone(),
            "user-1".into(),
            CHAT.into(),
            None,
        )
    };
    let (first, second) = tokio::join!(resume(), resume());
    assert_eq!(first.unwrap().binding.session_id, CHAT);
    assert_eq!(second.unwrap().binding.session_id, CHAT);
    assert_eq!(count.load(Ordering::SeqCst), 1);
    assert_eq!(
        f.store.personal_identity("user-1", CHAT).unwrap().title,
        "Research"
    );
}

#[tokio::test]
async fn configured_bot_that_previously_attached_cannot_silently_restart_a_lost_session() {
    let (f, runtime) = configured().await;
    f.store.lock_connection().unwrap().execute(
        "UPDATE conversations SET adapter_version='previous-attachment',state='ready' WHERE id=?1", [CHAT]
    ).unwrap();
    let error = resume_harness_session_serialized(
        runtime.clone(),
        f.tasks.clone(),
        "user-1".into(),
        CHAT.into(),
        None,
    )
    .await
    .unwrap_err();
    assert_eq!(error.code, "harness_session_unavailable");
    assert!(runtime.current_session_ids("user-1").unwrap().is_empty());
}

#[tokio::test]
async fn configured_bot_failed_before_binding_closes_its_old_attachment_before_retrying() {
    let (f, runtime) = configured().await;
    f.store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE conversations SET state='failed' WHERE id=?1",
            [CHAT],
        )
        .unwrap();
    let (bridge, count) = crate::harness_host::bridge::scripted_response_bridge(vec![
        Ok(HarnessResponse::AcknowledgedResult(AcknowledgedResult {
            op: "acknowledged".into(),
            session_id: Some(CHAT.into()),
        })),
        Ok(HarnessResponse::SessionReadyResult(ready(&f))),
    ]);
    bridge.remember_durable_ready(&ready(&f));
    *runtime.state.lock().unwrap() = RuntimeState::Running {
        user_id: "user-1".into(),
        bridge,
    };
    let result = resume_harness_session_serialized(
        runtime.clone(),
        f.tasks.clone(),
        "user-1".into(),
        CHAT.into(),
        None,
    )
    .await;
    assert!(
        result.is_ok(),
        "a never-bound failed setup must retry after confirmed close: {result:?}"
    );
    assert_eq!(
        count.load(Ordering::SeqCst),
        2,
        "old close must complete before one new startup"
    );
}

#[tokio::test]
async fn personal_engine_handoff_starts_the_selected_agent_in_the_same_bot_with_history() {
    let (f, runtime) = configured().await;
    f.store
        .append_item(AppendItem {
            id: "history",
            conversation_id: CHAT,
            user_id: "user-1",
            source: ItemSource::User,
            kind: ItemKind::UserMessage,
            native_event_id: None,
            turn_id: None,
            parent_item_id: None,
            content_origin: ContentOrigin::HumanProvided,
            rights_basis: "user_authored",
            text_content: Some("Remember Saturn."),
            payload_json: None,
            now: 1,
        })
        .unwrap();
    f.store.lock_connection().unwrap().execute(
        "INSERT INTO conversation_turns(id,conversation_id,user_item_id,ordinal,harness_id,started_at,completed_at,terminal_state,created_at) \
         VALUES('history-turn',?1,'history',1,'codex',1,2,'completed',1)", [CHAT],
    ).unwrap();
    f.store
        .update_personal_engine("user-1", CHAT, "copilot", Some("chosen"))
        .unwrap();
    let mut expected = ready(&f);
    expected.binding.harness_id = HarnessId("copilot".into());
    expected.binding.model_id = Some("chosen".into());
    let (bridge, count) = crate::harness_host::bridge::scripted_response_bridge(vec![Ok(
        HarnessResponse::SessionReadyResult(expected),
    )]);
    *runtime.state.lock().unwrap() = RuntimeState::Running {
        user_id: "user-1".into(),
        bridge,
    };
    let selected = resume_harness_session_serialized(
        runtime.clone(),
        f.tasks.clone(),
        "user-1".into(),
        CHAT.into(),
        None,
    )
    .await
    .unwrap();
    assert_eq!(selected.binding.session_id, CHAT);
    assert_eq!(selected.binding.harness_id.0, "copilot");
    assert_eq!(selected.binding.model_id.as_deref(), Some("chosen"));
    assert_eq!(count.load(Ordering::SeqCst), 1);
    assert!(super::personal_history::context(&f.store, "user-1", CHAT)
        .unwrap()
        .contains("Remember Saturn."));
    assert_eq!(
        f.store.personal_identity("user-1", CHAT).unwrap().title,
        "Research"
    );
    let count: i64 = f
        .store
        .lock_connection()
        .unwrap()
        .query_row("SELECT COUNT(*) FROM conversations", [], |row| row.get(0))
        .unwrap();
    assert_eq!(count, 1);
}

#[tokio::test]
async fn personal_engine_handoff_does_not_own_an_existing_control_run_for_failure_compensation() {
    let (f, runtime) = configured().await;
    let request = || {
        super::prepare_conversation_capability(
            runtime.store.clone(),
            "user-1".into(),
            CHAT.into(),
            CHAT.into(),
            "codex".into(),
            "Research".into(),
            false,
            false,
            None,
        )
    };
    let (_, created) = request().await.unwrap();
    assert!(
        created,
        "initial attachment owns its newly allocated control run"
    );
    let before = f
        .store
        .control_run_for_conversation("user-1", CHAT, CHAT)
        .unwrap()
        .unwrap();
    let (_, created) = request().await.unwrap();
    assert!(
        !created,
        "handoff cannot abort an existing run if startup fails"
    );
    let after = f
        .store
        .control_run_for_conversation("user-1", CHAT, CHAT)
        .unwrap()
        .unwrap();
    assert_eq!(before.run_id, after.run_id);
}
