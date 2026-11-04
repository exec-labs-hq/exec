//! Only a never-ready personal startup may recover its original Run.
use super::*;
use crate::harness_host::protocol::{HarnessFailure, HarnessFailureCode};
use std::sync::atomic::Ordering;

fn ready(f: &Fixture) -> SessionReadyResult {
    let thread = f.store.thread("user-1", CHAT).unwrap().unwrap();
    let path = f.tasks.resolve_execution_directory(&thread).unwrap();
    serde_json::from_value(serde_json::json!({"op":"session.ready","reused":false,
        "binding":{"sessionId":CHAT,"threadId":CHAT,"harnessId":"codex","nativeSessionId":null,
            "modelId":null,"worktreePath":path.to_str().unwrap(),"adapterVersion":"test","bindingGeneration":1,"phase":"ready"},
        "capabilities":{"authentication":"both","modelSelection":"new_session","commandDiscovery":"dynamic",
            "executableCommands":true,"approvals":"native_interactive","persistentSessions":false,"interrupt":true,
            "questions":true,"pluginsOrExtensions":true,"terminalAssistantContract":"required","nativeReconciliation":"full"},
        "models":[],"commands":[]
    })).unwrap()
}

async fn create(
    f: &Fixture,
    runtime: &Arc<HarnessHostRuntime>,
) -> Result<SessionReadyResult, ServiceError> {
    create_personal_conversation(
        runtime.clone(),
        f.tasks.clone(),
        "user-1".into(),
        f.source.clone(),
        "codex".into(),
        None,
        CHAT.into(),
    )
    .await
}

async fn failed_start() -> (
    Fixture,
    Arc<HarnessHostRuntime>,
    Arc<std::sync::atomic::AtomicUsize>,
    String,
) {
    let f = fixture();
    prepare(&f, "codex", None).unwrap();
    let (bridge, count) = crate::harness_host::bridge::scripted_response_bridge(vec![
        Err(HarnessFailure {
            code: HarnessFailureCode::InternalError,
            message: "temporary provider failure".into(),
            retryable: true,
        }),
        Ok(HarnessResponse::AcknowledgedResult(AcknowledgedResult {
            op: "acknowledged".into(),
            session_id: Some(CHAT.into()),
        })),
        Ok(HarnessResponse::SessionReadyResult(ready(&f))),
    ]);
    let runtime = Arc::new(HarnessHostRuntime::new(
        f.store.clone(),
        f.root.path().join("artifacts"),
        None,
        "test".into(),
    ));
    *runtime.state.lock().unwrap() = RuntimeState::Running {
        user_id: "user-1".into(),
        bridge,
    };
    assert!(create(&f, &runtime).await.is_err());
    let (id, phase): (String, String) = f
        .store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT id,phase FROM runs WHERE parent_conversation_id=?1",
            [CHAT],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!(phase, "settled");
    (f, runtime, count, id)
}

#[tokio::test]
async fn never_ready_personal_creation_retry_recovers_the_same_run_and_root() {
    let (f, runtime, count, run) = failed_start().await;
    let root: String = f
        .store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT id FROM orchestration_workers WHERE run_id=?1",
            [&run],
            |r| r.get(0),
        )
        .unwrap();
    let result = create(&f, &runtime)
        .await
        .expect("transient initial failure must be recoverable");
    assert!(result.binding.native_session_id.is_none());
    assert_eq!(count.load(Ordering::SeqCst), 3);
    let (runs, latest, worker, generation): (i64, String, String, i64) = {
        let db = f.store.lock_connection().unwrap();
        db.query_row(
        "SELECT (SELECT COUNT(*) FROM runs WHERE parent_conversation_id=?1),r.id,w.id,w.current_generation
         FROM runs r JOIN orchestration_workers w ON w.run_id=r.id WHERE r.parent_conversation_id=?1",[CHAT],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?))).unwrap()
    };
    assert_eq!((runs, latest, worker, generation), (1, run, root, 2));
    assert!(
        create(&f, &runtime).await.unwrap().reused,
        "durably ready NULL binding also replays"
    );
    assert_eq!(count.load(Ordering::SeqCst), 3);
}

#[tokio::test]
async fn personal_startup_compensation_refuses_prior_ready_children_jobs_and_closed_runs() {
    for guard in ["ready", "child", "job", "closed"] {
        let (f, runtime, count, run) = failed_start().await;
        {
            let db = f.store.lock_connection().unwrap();
            match guard {
                "ready" => {
                    db.execute(
                        "UPDATE conversations SET adapter_version='previously-ready' WHERE id=?1",
                        [CHAT],
                    )
                    .unwrap();
                }
                "closed" => {
                    db.execute(
                        "UPDATE runs SET children_closed_at_ms=1 WHERE id=?1",
                        [&run],
                    )
                    .unwrap();
                }
                "job" => {
                    db.execute("INSERT INTO run_jobs(run_id,state,created_at_ms,updated_at_ms) VALUES(?1,'cancelled',1,1)",[&run]).unwrap();
                }
                "child" => {
                    db.execute("INSERT INTO orchestration_workers(id,run_id,parent_worker_id,role_id,role_name,planner,mutation_capability,title,task,state,current_generation,created_at_ms,updated_at_ms,name,path)
                SELECT 'child',run_id,id,'role','Role',0,'read_only','Child','Task','completed',1,1,1,'child','/root/child' FROM orchestration_workers WHERE run_id=?1",[&run]).unwrap();
                }
                _ => unreachable!(),
            }
        }
        assert_eq!(
            create(&f, &runtime).await.unwrap_err().code,
            "personal_chat_ended",
            "{guard}"
        );
        assert_eq!(
            count.load(Ordering::SeqCst),
            2,
            "only native close, no provider restart for {guard}"
        );
        let stored: String = f
            .store
            .lock_connection()
            .unwrap()
            .query_row(
                "SELECT id FROM runs WHERE parent_conversation_id=?1",
                [CHAT],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(stored, run);
    }
}

#[tokio::test]
async fn personal_pending_startup_without_ready_inventory_requires_confirmed_close() {
    let (f, runtime, _, run) = failed_start().await;
    assert!(runtime.current_session_ids("user-1").unwrap().is_empty());
    let failure = || {
        Err(HarnessFailure {
            code: HarnessFailureCode::InternalError,
            message: "pending native owner has not stopped".into(),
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
        Ok(HarnessResponse::SessionReadyResult(ready(&f))),
    ]);
    *runtime.state.lock().unwrap() = RuntimeState::Running {
        user_id: "user-1".into(),
        bridge,
    };
    for attempt in 1..=2 {
        assert!(create(&f, &runtime).await.is_err());
        let sent: Vec<_> = operations
            .lock()
            .unwrap()
            .iter()
            .map(|(_, op)| op.clone())
            .collect();
        assert_eq!(
            sent,
            vec!["session.close"; attempt],
            "failed personal startup must close even without a ready inventory row"
        );
        let live:i64=f.store.lock_connection().unwrap().query_row(
            "SELECT COUNT(*) FROM mcp_conversation_capabilities WHERE conversation_id=?1 AND revoked_at_ms IS NULL",[CHAT],|r|r.get(0)).unwrap();
        assert_eq!(live, 0);
        assert!(runtime.current_session_ids("user-1").unwrap().is_empty());
    }
    assert!(create(&f, &runtime).await.is_ok());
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
    let (all, stored): (i64, String) = f
        .store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT COUNT(*),id FROM runs WHERE parent_conversation_id=?1",
            [CHAT],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!((all, stored), (1, run));
}
