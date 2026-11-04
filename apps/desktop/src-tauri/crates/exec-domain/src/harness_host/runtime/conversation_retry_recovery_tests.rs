//! Lost responses and failed cleanup retain one stable creation identity.
use super::*;
use crate::harness_host::protocol::HarnessFailure;
use std::sync::atomic::Ordering;

fn ready(f: &Fixture, harness: &str) -> SessionReadyResult {
    serde_json::from_value(serde_json::json!({"op":"session.ready","reused":false,
        "binding":{"sessionId":CHAT,"threadId":"thread-1","harnessId":harness,"nativeSessionId":null,
            "modelId":null,"worktreePath":f.worktree.path().to_str().unwrap(),"adapterVersion":"test","bindingGeneration":1,"phase":"ready"},
        "capabilities":{"authentication":"both","modelSelection":"new_session","commandDiscovery":"dynamic",
            "executableCommands":true,"approvals":"native_interactive","persistentSessions":false,"interrupt":true,
            "questions":true,"pluginsOrExtensions":true,"terminalAssistantContract":"required","nativeReconciliation":"full"},
        "models":[],"commands":[]
    })).unwrap()
}

async fn request(f: &Fixture, harness: &str) -> Result<SessionReadyResult, ServiceError> {
    operations::session_lifecycle::harness_session_create(
        f.runtime.clone(),
        f.tasks.clone(),
        "user-1".into(),
        "thread-1".into(),
        harness.into(),
        None,
        CHAT.into(),
        None,
        Some(UserMcpCaller::new(|| true)),
    )
    .await
}

fn attach(
    f: &Fixture,
    responses: Vec<Result<HarnessResponse, HarnessFailure>>,
) -> Arc<std::sync::atomic::AtomicUsize> {
    let (bridge, count) = crate::harness_host::bridge::scripted_response_bridge(responses);
    *f.runtime.state.lock().unwrap() = RuntimeState::Running {
        user_id: "user-1".into(),
        bridge,
    };
    count
}

#[tokio::test]
async fn ready_without_native_identity_replays_only_the_same_live_durable_attachment() {
    for harness in ["command_code", "antigravity"] {
        let f = fixture();
        let count = attach(
            &f,
            vec![Ok(HarnessResponse::SessionReadyResult(ready(&f, harness)))],
        );
        assert!(!request(&f, harness).await.unwrap().reused);
        let replay = request(&f, harness)
            .await
            .expect("successful NULL-native ready must replay");
        assert!(replay.reused);
        assert!(replay.binding.native_session_id.is_none());
        assert_eq!(
            count.load(Ordering::SeqCst),
            1,
            "replay must not restart or resume"
        );
        assert_eq!(
            create(&f, "thread-1", harness, Some("changed"), None)
                .await
                .code,
            "creation_request_conflict"
        );
        f.runtime.forget_session(CHAT);
        assert!(f.runtime.current_session_ids("user-1").unwrap().is_empty());
        *f.runtime.state.lock().unwrap() = RuntimeState::Running {
            user_id: "user-1".into(),
            bridge: crate::harness_host::bridge::bridge_with_attached_session(CHAT),
        };
        assert_eq!(
            request(&f, harness).await.unwrap_err().code,
            "harness_starting",
            "another epoch with an ambiguous attachment cannot inherit cached ready"
        );
    }
}

#[tokio::test]
async fn failed_startup_close_is_retried_before_any_new_create() {
    let f = fixture();
    f.runtime
        .store
        .lock_connection()
        .unwrap()
        .execute_batch(
            "CREATE TRIGGER fail_bind BEFORE UPDATE OF native_session_id ON conversations
         BEGIN SELECT RAISE(FAIL,'bind unavailable'); END;",
        )
        .unwrap();
    let ack = || {
        Ok(HarnessResponse::AcknowledgedResult(AcknowledgedResult {
            op: "acknowledged".into(),
            session_id: Some(CHAT.into()),
        }))
    };
    let count = attach(
        &f,
        vec![
            Ok(HarnessResponse::SessionReadyResult(ready(&f, "codex"))),
            Err(HarnessFailure {
                code: crate::harness_host::protocol::HarnessFailureCode::InternalError,
                message: "busy".into(),
                retryable: true,
            }),
            Err(HarnessFailure {
                code: crate::harness_host::protocol::HarnessFailureCode::InternalError,
                message: "still busy".into(),
                retryable: true,
            }),
            ack(),
            Ok(HarnessResponse::SessionReadyResult(ready(&f, "codex"))),
        ],
    );
    assert!(request(&f, "codex").await.is_err());
    assert_eq!(count.load(Ordering::SeqCst), 2);
    let live_grants:i64=f.runtime.store.lock_connection().unwrap().query_row(
        "SELECT COUNT(*) FROM mcp_conversation_capabilities WHERE conversation_id=?1 AND revoked_at_ms IS NULL",[CHAT],|r|r.get(0)).unwrap();
    assert_eq!(
        live_grants, 0,
        "unconfirmed failed startup must lose its authority"
    );
    f.runtime
        .store
        .lock_connection()
        .unwrap()
        .execute_batch("DROP TRIGGER fail_bind")
        .unwrap();
    assert!(
        request(&f, "codex").await.is_err(),
        "unconfirmed close must not restart"
    );
    assert_eq!(count.load(Ordering::SeqCst), 3);
    assert!(
        request(&f, "codex").await.is_ok(),
        "retry must confirm close then restart"
    );
    assert_eq!(count.load(Ordering::SeqCst), 5);
}

#[tokio::test]
async fn recovered_plan_republishes_guide_before_start_after_publish_failure() {
    let f = fixture();
    let blocker = f.worktree.path().join(".agents");
    std::fs::write(&blocker, "temporary obstruction").unwrap();
    let plan = Some("Plan OAuth support");
    assert_eq!(
        create(&f, "thread-1", "codex", None, plan).await.code,
        "planning_unavailable"
    );
    let artifacts = f
        .runtime
        .store
        .plan_session_artifacts("user-1", CHAT)
        .unwrap()
        .unwrap();
    let document = Path::new(&artifacts.directory).join("plan.md");
    std::fs::write(&document, "person's plan").unwrap();
    std::fs::remove_file(blocker).unwrap();
    assert_eq!(
        create(&f, "thread-1", "codex", None, plan).await.code,
        "not_allowed"
    );
    assert!(
        f.worktree
            .path()
            .join(".agents/skills/exec-planner-guide/SKILL.md")
            .is_file(),
        "recovery must finish guide publication"
    );
    assert_eq!(std::fs::read_to_string(document).unwrap(), "person's plan");
}

#[tokio::test]
async fn pending_startup_without_ready_inventory_requires_close_before_any_fresh_create() {
    let f = fixture();
    assert_eq!(
        create(&f, "thread-1", "codex", None, None).await.code,
        "not_allowed"
    );
    let initial_grants: i64 = f
        .runtime
        .store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT COUNT(*) FROM mcp_conversation_capabilities WHERE conversation_id=?1",
            [CHAT],
            |r| r.get(0),
        )
        .unwrap();
    let failure = || {
        Err(HarnessFailure {
            code: crate::harness_host::protocol::HarnessFailureCode::InternalError,
            message: "pending native startup cannot stop yet".into(),
            retryable: true,
        })
    };
    let (bridge, count, operations) = crate::harness_host::bridge::scripted_recording_bridge(vec![
        failure(),
        failure(),
        Ok(HarnessResponse::AcknowledgedResult(AcknowledgedResult {
            op: "acknowledged".into(),
            session_id: Some(CHAT.into()),
        })),
        Ok(HarnessResponse::SessionReadyResult(ready(&f, "codex"))),
    ]);
    *f.runtime.state.lock().unwrap() = RuntimeState::Running {
        user_id: "user-1".into(),
        bridge,
    };
    for attempt in 1..=2 {
        assert!(f.runtime.current_session_ids("user-1").unwrap().is_empty());
        assert!(request(&f, "codex").await.is_err());
        let sent: Vec<_> = operations
            .lock()
            .unwrap()
            .iter()
            .map(|(_, op)| op.clone())
            .collect();
        assert_eq!(
            sent,
            vec!["session.close"; attempt],
            "a pending Core owner is absent from ready inventory"
        );
        let (all,live):(i64,i64)=f.runtime.store.lock_connection().unwrap().query_row(
            "SELECT COUNT(*),COUNT(CASE WHEN revoked_at_ms IS NULL THEN 1 END) FROM mcp_conversation_capabilities WHERE conversation_id=?1",
            [CHAT],|r|Ok((r.get(0)?,r.get(1)?))).unwrap();
        assert_eq!(
            (all, live),
            (initial_grants, 0),
            "cleanup refusal must never issue another secret"
        );
    }
    assert!(request(&f, "codex").await.is_ok());
    assert_eq!(count.load(Ordering::SeqCst), 4);
    let sent: Vec<_> = operations
        .lock()
        .unwrap()
        .iter()
        .map(|(_, op)| op.clone())
        .collect();
    assert_eq!(
        sent,
        vec![
            "session.close",
            "session.close",
            "session.close",
            "session.create"
        ]
    );
}
