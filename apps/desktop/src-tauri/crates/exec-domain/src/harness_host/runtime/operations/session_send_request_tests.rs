//! Retry the same foreground send through SQLite and the actual native request path.
use super::super::*;
use super::session_send::{harness_session_send, SessionSendContext, SessionSendInput};
use std::sync::atomic::{AtomicUsize, Ordering};

const REQUEST: &str = "ad735498-c874-45fe-bb85-8887866342e7";

pub(super) struct Fixture {
    pub(super) runtime: Arc<HarnessHostRuntime>,
    tasks: Arc<TaskService>,
    pub(super) count: Arc<AtomicUsize>,
    _directory: tempfile::TempDir,
}

pub(super) fn fixture(first_fails: bool) -> Fixture {
    let directory = tempfile::tempdir().unwrap();
    let store = Arc::new(crate::store::tests::store_with_conversation());
    let runtime = Arc::new(HarnessHostRuntime::new(
        store,
        directory.path().join("artifacts"),
        None,
        "test".into(),
    ));
    let ack = || {
        Ok(HarnessResponse::AcknowledgedResult(AcknowledgedResult {
            op: "acknowledged".into(),
            session_id: Some("conversation-1".into()),
        }))
    };
    let first = if first_fails {
        Err(crate::harness_host::protocol::HarnessFailure {
            code: crate::harness_host::protocol::HarnessFailureCode::InternalError,
            message: "Delivery outcome unavailable".into(),
            retryable: true,
        })
    } else {
        ack()
    };
    let (bridge, count) = crate::harness_host::bridge::scripted_response_bridge(vec![first, ack()]);
    let ready = serde_json::from_value(serde_json::json!({"op":"session.ready","reused":false,
        "binding":{"sessionId":"conversation-1","threadId":"thread-1","harnessId":"codex","nativeSessionId":null,
          "modelId":null,"worktreePath":"/tmp/thread-1","adapterVersion":"test","bindingGeneration":1,"phase":"ready"},
        "capabilities":{"authentication":"both","modelSelection":"new_session","commandDiscovery":"dynamic",
          "executableCommands":true,"approvals":"native_interactive","persistentSessions":false,"interrupt":true,
          "questions":true,"pluginsOrExtensions":true,"terminalAssistantContract":"required","nativeReconciliation":"full"},
        "models":[],"commands":[]})).unwrap();
    bridge.remember_durable_ready(&ready);
    *runtime.state.lock().unwrap() = RuntimeState::Running {
        user_id: "user-1".into(),
        bridge,
    };
    let tasks = Arc::new(TaskService::new(directory.path().join("tasks")).unwrap());
    Fixture {
        runtime,
        tasks,
        count,
        _directory: directory,
    }
}

pub(super) fn input() -> SessionSendInput {
    SessionSendInput {
        conversation_id: "conversation-1".into(),
        text: "Fix the audio issue".into(),
        pasted_text_attachments: None,
        display_text: None,
        effort: None,
        continuation_ticket: None,
        request_id: Some(REQUEST.into()),
    }
}

pub(super) async fn send(
    f: &Fixture,
    input: SessionSendInput,
) -> Result<AcknowledgedResult, ServiceError> {
    harness_session_send(
        SessionSendContext {
            runtime: f.runtime.clone(),
            user_id: "user-1".into(),
            tasks: f.tasks.clone(),
            sessions: crate::agent_sessions::AgentSessionService::new(),
            native_caller: Some(UserMcpCaller::new(|| true)),
        },
        input,
    )
    .await
}

/// What the Host's own "turn finished" event does: the conversation stops being busy.
pub(super) fn host_finishes_the_turn(f: &Fixture) {
    let RuntimeState::Running { bridge, .. } = &*f.runtime.state.lock().unwrap() else {
        panic!("fixture runs a Host");
    };
    bridge.end_turn_for_test("conversation-1");
}

pub(super) fn complete_first_turn(f: &Fixture) {
    let id: String = f
        .runtime
        .store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT id FROM conversation_turns ORDER BY ordinal LIMIT 1",
            [],
            |row| row.get(0),
        )
        .unwrap();
    f.runtime
        .store
        .settle_turn(crate::store::ledger::TurnSettlement {
            turn_id: &id,
            terminal_source_key: "native:completed",
            terminal_state: TurnTerminalState::Completed,
            now: 200,
        })
        .unwrap();
}

#[tokio::test]
async fn lost_reply_after_completion_replays_one_canonical_turn_without_a_second_provider_send() {
    let f = fixture(false);
    let _lost_reply = send(&f, input()).await.unwrap();
    complete_first_turn(&f);
    assert!(send(&f, input()).await.is_ok());
    assert_eq!(
        f.count.load(Ordering::SeqCst),
        1,
        "completed request must never execute twice"
    );
    let counts: (i64, i64) = f
        .runtime
        .store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT (SELECT COUNT(*) FROM conversation_items WHERE kind='user_message'),
                (SELECT COUNT(*) FROM conversation_turns)",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(counts, (1, 1));
}

#[tokio::test]
async fn a_reused_request_refuses_changed_text_display_attachment_or_effort() {
    for changed in ["text", "display", "attachment", "effort"] {
        let f = fixture(false);
        send(&f, input()).await.unwrap();
        complete_first_turn(&f);
        let mut retry = input();
        match changed {
            "text" => retry.text = "Different request".into(),
            "display" => retry.display_text = Some("Different display".into()),
            "attachment" => {
                retry.pasted_text_attachments = Some(vec![PastedTextAttachmentInput {
                    text: "Different attachment".into(),
                }])
            }
            _ => retry.effort = Some("high".into()),
        }
        let error = send(&f, retry)
            .await
            .expect_err("a changed request is not a retry");
        assert_eq!(error.code, "send_request_conflict", "{changed}");
        assert!(!error.retryable);
        assert_eq!(f.count.load(Ordering::SeqCst), 1);
    }
}

#[tokio::test]
async fn a_pending_or_failed_dispatch_is_uncertain_and_never_automatically_sent_again() {
    for first_fails in [false, true] {
        let f = fixture(first_fails);
        let first = send(&f, input()).await;
        assert_eq!(first.is_err(), first_fails);
        let error = send(&f, input())
            .await
            .expect_err("an existing user item alone proves no completion");
        assert_eq!(error.code, "send_delivery_unconfirmed");
        assert_eq!(f.count.load(Ordering::SeqCst), 1);
    }
}

#[tokio::test]
async fn replay_never_crosses_the_owned_conversation_boundary() {
    let f = fixture(false);
    send(&f, input()).await.unwrap();
    complete_first_turn(&f);
    let error = harness_session_send(
        SessionSendContext {
            runtime: f.runtime.clone(),
            user_id: "user-2".into(),
            tasks: f.tasks.clone(),
            sessions: crate::agent_sessions::AgentSessionService::new(),
            native_caller: Some(UserMcpCaller::new(|| true)),
        },
        input(),
    )
    .await
    .unwrap_err();
    assert_eq!(error.code, "conversation_unavailable");
    assert!(!error.retryable);
    assert_eq!(f.count.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn ordinary_sends_without_a_request_id_remain_distinct_deliberate_messages() {
    let f = fixture(false);
    let mut first = input();
    first.request_id = None;
    send(&f, first).await.unwrap();
    complete_first_turn(&f);
    let mut second = input();
    second.request_id = None;
    send(&f, second).await.unwrap();
    assert_eq!(f.count.load(Ordering::SeqCst), 2);
}

#[test]
fn concurrent_request_admission_is_atomic_across_database_connections() {
    use crate::store::ledger::RequestedSendState;
    use std::sync::Barrier;
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("ledger.sqlite");
    let first = Store::open(&path).unwrap();
    first.lock_connection().unwrap().execute_batch(
        "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('u','u@example.test',1,1);
         INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
           VALUES('repo','u','Exec','local','/tmp/exec','main',1,1);
         INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path)
           VALUES('thread','repo','u','Thread',1,1,1,'main','/tmp/thread');
         INSERT INTO conversations(id,thread_id,user_id,title,harness_id,created_at,updated_at)
           VALUES('chat','thread','u','Chat','codex',1,1);",
    ).unwrap();
    let second = Store::open(&path).unwrap();
    let barrier = Arc::new(Barrier::new(2));
    let workers = [first, second]
        .into_iter()
        .map(|store| {
            let barrier = barrier.clone();
            std::thread::spawn(move || {
                barrier.wait();
                store
                    .begin_requested_user_turn(
                        BeginUserTurn {
                            item: AppendItem {
                                id: REQUEST,
                                conversation_id: "chat",
                                user_id: "u",
                                source: ItemSource::User,
                                kind: ItemKind::UserMessage,
                                native_event_id: None,
                                turn_id: None,
                                parent_item_id: None,
                                content_origin: ContentOrigin::HumanProvided,
                                rights_basis: "user_authored",
                                text_content: Some("Check"),
                                payload_json: None,
                                now: 1,
                            },
                            turn: NewTurn {
                                id: REQUEST,
                                conversation_id: "chat",
                                user_item_id: REQUEST,
                                native_turn_id: None,
                                harness_id: "codex",
                                model_id: None,
                                adapter_version: None,
                                now: 1,
                            },
                        },
                        &[],
                        REQUEST,
                        &"0".repeat(64),
                    )
                    .unwrap()
            })
        })
        .collect::<Vec<_>>();
    let results = workers
        .into_iter()
        .map(|worker| worker.join().unwrap())
        .collect::<Vec<_>>();
    assert_eq!(
        results
            .iter()
            .filter(|state| **state == RequestedSendState::New)
            .count(),
        1
    );
    assert_eq!(
        results
            .iter()
            .filter(|state| **state == RequestedSendState::Unconfirmed)
            .count(),
        1
    );
    let check = Store::open(&path).unwrap();
    let counts: (i64,i64) = check.lock_connection().unwrap().query_row(
        "SELECT (SELECT COUNT(*) FROM conversation_items),(SELECT COUNT(*) FROM conversation_turns)", [],
        |row| Ok((row.get(0)?,row.get(1)?)),
    ).unwrap();
    assert_eq!(counts, (1, 1));
}
