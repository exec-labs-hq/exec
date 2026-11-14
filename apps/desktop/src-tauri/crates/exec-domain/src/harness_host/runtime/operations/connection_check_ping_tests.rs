//! An answered test still cannot enable an agent whose test process is stopping.
use super::*;
use crate::harness_host::protocol::{HarnessFailure, HarnessFailureCode};

fn ready() -> HarnessResponse {
    HarnessResponse::SessionReadyResult(serde_json::from_value(serde_json::json!({
        "op":"session.ready","reused":false,
        "binding":{"sessionId":"ping-1","threadId":"scope","harnessId":"codex","nativeSessionId":"native",
            "modelId":"model","worktreePath":"/tmp","adapterVersion":"test","bindingGeneration":1,"phase":"ready"},
        "capabilities":{"authentication":"both","modelSelection":"new_session","commandDiscovery":"dynamic",
            "executableCommands":true,"approvals":"native_interactive","persistentSessions":true,"interrupt":true,
            "questions":true,"pluginsOrExtensions":true,"terminalAssistantContract":"required","nativeReconciliation":"full"},
        "models":[],"commands":[]
    })).unwrap())
}

#[tokio::test]
async fn completed_ping_requires_acknowledged_close_before_readiness() {
    let root = tempfile::tempdir().unwrap();
    let runtime = Arc::new(HarnessHostRuntime::new(
        Arc::new(Store::open_in_memory().unwrap()),
        root.path().join("artifacts"),
        None,
        "test".into(),
    ));
    let ack = || {
        Ok(HarnessResponse::AcknowledgedResult(AcknowledgedResult {
            op: "acknowledged".into(),
            session_id: Some("ping-1".into()),
        }))
    };
    let (bridge, _, operations) = crate::harness_host::bridge::scripted_recording_bridge(vec![
        Ok(ready()),
        ack(),
        Ok(serde_json::from_value(
            serde_json::json!({"op":"session.output", "sessionId":"ping-1", "text":"Live reply"}),
        )
        .unwrap()),
        Err(HarnessFailure {
            code: HarnessFailureCode::InvalidRequest,
            message: "close still pending".into(),
            retryable: true,
        }),
        ack(),
        ack(),
    ]);
    *runtime.state.lock().unwrap() = RuntimeState::Running {
        user_id: "user-1".into(),
        bridge,
    };
    let worker_runtime = runtime.clone();
    let worker = tokio::spawn(async move {
        run_owned_ping(
            worker_runtime,
            "user-1",
            "codex",
            "Codex",
            false,
            Instant::now(),
            Arc::new(AtomicBool::new(false)),
            "ping-1".into(),
        )
        .await
    });
    tokio::time::timeout(Duration::from_secs(2), async {
        while !operations
            .lock()
            .unwrap()
            .iter()
            .any(|(_, op)| op == "session.send")
        {
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    runtime
        .scoped_session_watchers
        .lock()
        .unwrap()
        .get("ping-1")
        .unwrap()
        .send(ScopedSessionSignal::TurnCompleted)
        .unwrap();
    let check = worker.await.unwrap().unwrap();
    assert!(
        !check.ok,
        "a pending physical close must not enable the agent"
    );
    assert_eq!(check.status, "unavailable");
    assert!(check.message.contains("stopping"));
}

#[tokio::test]
async fn completed_ping_checks_nonempty_private_output_before_readiness() {
    for (output, expected_ready) in [
        (Ok(serde_json::from_value(
            serde_json::json!({"op":"session.output", "sessionId":"ping-1", "text":""}),
        )
        .unwrap()), false),
        (Err(HarnessFailure {
            code: HarnessFailureCode::UnsupportedCapability,
            message: "Tool activity prevents private output".into(),
            retryable: false,
        }), false),
        (Ok(serde_json::from_value(serde_json::json!({"op":"session.output", "sessionId":"ping-1", "text":"Ready to help with your coding task."})).unwrap()), true),
    ] {
        let root = tempfile::tempdir().unwrap();
        let runtime = Arc::new(HarnessHostRuntime::new(
            Arc::new(Store::open_in_memory().unwrap()),
            root.path().join("artifacts"),
            None,
            "test".into(),
        ));
        let ack = || {
            Ok(HarnessResponse::AcknowledgedResult(AcknowledgedResult {
                op: "acknowledged".into(),
                session_id: Some("ping-1".into()),
            }))
        };
        let (bridge, _, operations) = crate::harness_host::bridge::scripted_recording_bridge(vec![
            Ok(ready()),
            ack(),
            output,
            ack(),
            ack(),
        ]);
        *runtime.state.lock().unwrap() = RuntimeState::Running {
            user_id: "user-1".into(),
            bridge,
        };
        let worker_runtime = runtime.clone();
        let worker = tokio::spawn(async move {
            run_owned_ping(
                worker_runtime,
                "user-1",
                "codex",
                "Codex",
                false,
                Instant::now(),
                Arc::new(AtomicBool::new(false)),
                "ping-1".into(),
            )
            .await
        });
        tokio::time::timeout(Duration::from_secs(2), async {
            while !operations
                .lock()
                .unwrap()
                .iter()
                .any(|(_, op)| op == "session.send")
            {
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
        runtime
            .scoped_session_watchers
            .lock()
            .unwrap()
            .get("ping-1")
            .unwrap()
            .send(ScopedSessionSignal::TurnCompleted)
            .unwrap();
        let check = worker.await.unwrap().unwrap();
        assert!(
            operations
                .lock()
                .unwrap()
                .iter()
                .any(|(_, op)| op == "session.output.get"),
            "completed pings must validate private output"
        );
        assert_eq!(check.ok, expected_ready, "only valid nonempty private output can prove readiness");
    }
}
