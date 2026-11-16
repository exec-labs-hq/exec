//! A chat whose Harness Host answers from a script, so a send or a steer can be driven through the real
//! ledger and the real request path without a vendor agent.
use super::super::*;
use std::sync::atomic::AtomicUsize;

pub(super) struct Fixture {
    pub(super) events: Arc<Mutex<Vec<(String, Value)>>>,
    pub(super) runtime: Arc<HarnessHostRuntime>,
    pub(super) tasks: Arc<TaskService>,
    pub(super) count: Arc<AtomicUsize>,
    _directory: tempfile::TempDir,
}

struct RecordingEvents(Arc<Mutex<Vec<(String, Value)>>>);

impl EventSink for RecordingEvents {
    fn publish(&self, _: EventScope, event: &str, payload: Value) {
        self.0.lock().unwrap().push((event.to_owned(), payload));
    }
}

pub(super) fn fixture(first_fails: bool) -> Fixture {
    fixture_scripted(|ack| {
        let first = if first_fails {
            Err(crate::harness_host::protocol::HarnessFailure {
                code: crate::harness_host::protocol::HarnessFailureCode::InternalError,
                message: "Delivery outcome unavailable".into(),
                retryable: true,
            })
        } else {
            ack()
        };
        vec![first, ack()]
    })
}

/// A Host that answers each request in turn with `script`, which is given the plain acknowledgement.
pub(super) fn fixture_scripted(
    script: impl FnOnce(
        &dyn Fn() -> Result<HarnessResponse, crate::harness_host::protocol::HarnessFailure>,
    )
        -> Vec<Result<HarnessResponse, crate::harness_host::protocol::HarnessFailure>>,
) -> Fixture {
    let directory = tempfile::tempdir().unwrap();
    let store = Arc::new(crate::store::tests::store_with_conversation());
    let events = Arc::new(Mutex::new(Vec::new()));
    let runtime = Arc::new(HarnessHostRuntime::with_capabilities(
        store,
        directory.path().join("artifacts"),
        None,
        "test".into(),
        HarnessRuntimeCapabilities {
            events: Arc::new(RecordingEvents(events.clone())),
            ..HarnessRuntimeCapabilities::detached()
        },
    ));
    let ack = || {
        Ok(HarnessResponse::AcknowledgedResult(AcknowledgedResult {
            op: "acknowledged".into(),
            session_id: Some("conversation-1".into()),
        }))
    };
    let (bridge, count) = crate::harness_host::bridge::scripted_response_bridge(script(&ack));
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
        events,
        tasks,
        count,
        _directory: directory,
    }
}
