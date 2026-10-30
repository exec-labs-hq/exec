//! Cross-process task-lifecycle regression.
//!
//! The fake executable replaces only the external vendor and model.
//! The Node Harness Host, Pi adapter, Rust bridge, event validator, and SQLite
//! ledger are production code, which keeps this test aligned with the failure
//! boundary that produced the reconnect screen.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;

use crate::harness_host::bridge::{
    resolve_core_root, EventObserver, HarnessHostBridge, HarnessHostLaunchConfig, ObserveError,
};
use crate::harness_host::protocol::{
    HarnessContentRequest, HarnessContentResponse, HarnessFailure, HarnessFailureCode, HarnessId,
    HarnessRequest, HarnessResponse, SessionCreateRequest, SessionCreateRequestTranscriptProtocol,
    SessionResumeRequest, SessionResumeRequestTranscriptProtocol, SessionSendRequest,
};
use crate::operation::process::ChildProcessRegistry;
use crate::store::ledger::{
    AppendItem, BeginUserTurn, BindNativeSession, ContentOrigin, ItemKind, ItemSource,
    NewConversationBinding, NewTurn, QuarantineDiagnostic,
};
use crate::store::{tests::store_with_conversation, Store};

const USER_ID: &str = "user-1";
const CONVERSATION_ID: &str = "pi-lifecycle-integration";
const EXEC_TURN_ID: &str = "exec-turn-integration";

struct TemporaryWorktree(PathBuf);

impl TemporaryWorktree {
    fn create() -> Self {
        let path = std::env::temp_dir().join(format!("exec-pi-lifecycle-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&path).expect("the temporary worktree must be created");
        Self(path)
    }

    fn path(&self) -> &std::path::Path {
        &self.0
    }
}

impl Drop for TemporaryWorktree {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

struct LedgerObserver {
    store: Arc<Store>,
    rejected: AtomicUsize,
    quarantined: AtomicUsize,
}

impl EventObserver for LedgerObserver {
    fn observe(
        &self,
        envelope: crate::harness_host::protocol::HarnessEventEnvelope,
    ) -> Result<(), ObserveError> {
        let session_id = envelope.session_id.clone();
        let Some(session_id) = session_id else {
            return Ok(());
        };
        self.store
            .append_harness_event(&session_id, &envelope, 1_786_646_000)
            .map_err(|err| ObserveError::SessionFault {
                session_id,
                exec_turn_id: envelope.exec_turn_id,
                event_id: Some(envelope.event_id),
                category: "event_persistence",
                detail: Some(err.to_string()),
                scope: exec_domain::harness_host::runtime::SessionFaultScope::Fatal,
            })
    }

    fn reject(&self, _reason: String) {
        self.rejected.fetch_add(1, Ordering::SeqCst);
    }

    fn quarantine(
        &self,
        session_id: &str,
        exec_turn_id: Option<&str>,
        diagnostic: QuarantineDiagnostic<'_>,
    ) -> Result<(), ObserveError> {
        self.quarantined.fetch_add(1, Ordering::SeqCst);
        self.store
            .quarantine_host_conversation(session_id, exec_turn_id, diagnostic, 1_786_646_001)
            .map_err(|_| ObserveError::StoreFault {
                category: "store_unavailable",
            })
    }

    fn fail_turn(
        &self,
        session_id: &str,
        exec_turn_id: Option<&str>,
        diagnostic: QuarantineDiagnostic<'_>,
    ) -> Result<(), ObserveError> {
        self.store
            .fail_host_turn(session_id, exec_turn_id, diagnostic, 1_786_646_001)
            .map_err(|_| ObserveError::StoreFault {
                category: "store_unavailable",
            })
    }

    fn begin_reconcile_turn(
        &self,
        session_id: &str,
        exec_turn_id: &str,
    ) -> Result<bool, ObserveError> {
        match self
            .store
            .begin_native_reconciliation(USER_ID, session_id, exec_turn_id)
        {
            Ok(_) => Ok(true),
            Err(crate::store::ledger::LedgerError::InvalidEvent(_)) => Ok(false),
            Err(crate::store::ledger::LedgerError::UnknownConversation) => Ok(false),
            Err(_) => Err(ObserveError::StoreFault {
                category: "store_unavailable",
            }),
        }
    }

    fn finish_reconcile_turn(
        &self,
        session_id: &str,
        exec_turn_id: &str,
        succeeded: bool,
        diagnostic: QuarantineDiagnostic<'_>,
    ) -> Result<(), ObserveError> {
        let finish_result = self
            .store
            .finish_native_reconciliation(exec_turn_id, succeeded);
        if !succeeded {
            self.store
                .fail_host_turn(session_id, Some(exec_turn_id), diagnostic, 1_786_646_001)
                .map_err(|_| ObserveError::StoreFault {
                    category: "store_unavailable",
                })?;
        }
        finish_result.map_err(|_| ObserveError::StoreFault {
            category: "store_unavailable",
        })
    }

    fn disconnected(&self) {}

    fn epoch_failed(&self, _active_turns: Vec<(String, String)>, _category: &'static str) {}

    fn content_request(
        &self,
        _request: HarnessContentRequest,
    ) -> Result<HarnessContentResponse, HarnessFailure> {
        Err(HarnessFailure {
            code: HarnessFailureCode::UnsupportedCapability,
            message: "The fixture does not stream artifacts.".into(),
            retryable: false,
        })
    }
}

#[tokio::test]
async fn multi_iteration_native_task_commits_once_without_quarantining_the_binding() {
    let core_root = resolve_core_root().expect("the monorepo core package must resolve");
    assert!(
        core_root.join("node_modules/.bin/tsx").is_file(),
        "run `make install` before the cross-process Harness Host regression"
    );

    let fixture = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("src/integration_tests/fixtures/fake_pi_rpc.mjs");
    assert!(fixture.is_file(), "the deterministic Pi fixture must exist");
    let worktree = TemporaryWorktree::create();

    let store = Arc::new(store_with_conversation());
    store
        .create_conversation_binding(NewConversationBinding {
            id: CONVERSATION_ID,
            thread_id: "thread-1",
            user_id: USER_ID,
            title: "Lifecycle integration",
            title_source: "generated",
            harness_id: "pi",
            selected_model_id: None,
            adapter_version: None,
            transcript_protocol: "v2",
            now: 1,
        })
        .unwrap();

    let observer = Arc::new(LedgerObserver {
        store: store.clone(),
        rejected: AtomicUsize::new(0),
        quarantined: AtomicUsize::new(0),
    });
    let registry = ChildProcessRegistry::new();
    let bridge = HarnessHostBridge::spawn(
        &core_root,
        registry.clone(),
        observer.clone(),
        HarnessHostLaunchConfig {
            executable_paths: HashMap::from([(
                "pi".to_string(),
                fixture.to_string_lossy().into_owned(),
            )]),
            sensitive_environment: HashMap::new(),
            diagnostics_directory: None,
            diagnostic_channel: "development".into(),
        },
    )
    .expect("the real Harness Host must start");

    let ready = bridge
        .request(HarnessRequest::SessionCreateRequest(SessionCreateRequest {
            custom_mcp_config: None,
            harness_id: HarnessId("pi".into()),
            model_id: None,
            op: "session.create".into(),
            session_id: CONVERSATION_ID.into(),
            thread_id: "thread-1".into(),
            worktree_path: worktree.path().to_string_lossy().into_owned(),
            transcript_protocol: Some(SessionCreateRequestTranscriptProtocol::V2),
            session_mode: None,
            planning_environment: None,
            mcp_token: None,
            file_policy: None,
        }))
        .await
        .expect("the deterministic Pi session must open");
    let HarnessResponse::SessionReadyResult(ready) = ready else {
        panic!("session.create returned the wrong response");
    };
    store
        .bind_native_session(BindNativeSession {
            user_id: USER_ID,
            conversation_id: CONVERSATION_ID,
            native_session_id: ready.binding.native_session_id.as_deref(),
            selected_model_id: ready.binding.model_id.as_deref(),
            adapter_version: Some(&ready.binding.adapter_version),
            binding_generation: ready.binding.binding_generation,
            terminal_assistant_contract: "required",
            native_reconciliation: "none",
            now: 2,
        })
        .unwrap();
    store
        .begin_user_turn(BeginUserTurn {
            item: AppendItem {
                id: "user-item-integration",
                conversation_id: CONVERSATION_ID,
                user_id: USER_ID,
                source: ItemSource::User,
                kind: ItemKind::UserMessage,
                native_event_id: None,
                turn_id: None,
                parent_item_id: None,
                content_origin: ContentOrigin::HumanProvided,
                rights_basis: "user_authored",
                text_content: Some("Read package metadata"),
                payload_json: None,
                now: 3,
            },
            turn: NewTurn {
                id: EXEC_TURN_ID,
                conversation_id: CONVERSATION_ID,
                user_item_id: "user-item-integration",
                native_turn_id: None,
                harness_id: "pi",
                model_id: ready.binding.model_id.as_deref(),
                adapter_version: Some(&ready.binding.adapter_version),
                now: 3,
            },
        })
        .unwrap();

    let response = bridge
        .request(HarnessRequest::SessionSendRequest(SessionSendRequest {
            exec_turn_id: EXEC_TURN_ID.into(),
            op: "session.send".into(),
            session_id: CONVERSATION_ID.into(),
            text: "Read package metadata".into(),
            effort: None,
        }))
        .await
        .expect("the task must be admitted");
    assert!(matches!(response, HarnessResponse::AcknowledgedResult(_)));

    let duplicate_resume = bridge
        .request(HarnessRequest::SessionResumeRequest(SessionResumeRequest {
            custom_mcp_config: None,
            harness_id: HarnessId("pi".into()),
            model_id: ready.binding.model_id.clone(),
            native_session_id: ready
                .binding
                .native_session_id
                .clone()
                .expect("the created Pi binding must have a durable native session"),
            op: "session.resume".into(),
            session_id: CONVERSATION_ID.into(),
            thread_id: "thread-1".into(),
            worktree_path: worktree.path().to_string_lossy().into_owned(),
            planning_environment: None,
            mcp_token: None,
            file_policy: None,
            transcript_protocol: Some(SessionResumeRequestTranscriptProtocol::V2),
        }))
        .await
        .expect(
            "a matching live binding during a turn must not invoke the rejecting native resume",
        );
    let HarnessResponse::SessionReadyResult(duplicate_ready) = duplicate_resume else {
        panic!("duplicate session.resume returned the wrong response");
    };
    assert!(
        duplicate_ready.reused,
        "the duplicate response must explicitly identify the existing attachment"
    );
    assert_eq!(
        duplicate_ready.binding.binding_generation, ready.binding.binding_generation,
        "reusing a live binding must preserve its generation"
    );
    assert_eq!(
        duplicate_ready.binding.phase,
        crate::harness_host::protocol::SessionPhase::Working,
        "a duplicate resume during a turn must report the live working state"
    );
    assert_eq!(
        registry.live_group_count(),
        1,
        "duplicate resume must not spawn a second native agent process"
    );

    let mut settled = false;
    for _ in 0..200 {
        settled = store
            .conversation_turns(USER_ID, CONVERSATION_ID)
            .unwrap()
            .iter()
            .any(|turn| {
                turn.id == EXEC_TURN_ID && turn.terminal_state.as_deref() == Some("completed")
            });
        if settled {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert!(settled, "the complete native run must settle the Exec turn");
    // Coalesced phase state follows the durable terminal frame. Give that lane
    // time to cross the same bridge so a late ownership rejection cannot hide
    // behind the terminal assertion.
    tokio::time::sleep(Duration::from_millis(100)).await;

    let binding = store
        .conversation_binding(USER_ID, CONVERSATION_ID)
        .unwrap()
        .expect("the binding must remain readable");
    let turns = store.conversation_turns(USER_ID, CONVERSATION_ID).unwrap();
    let turn = turns
        .iter()
        .find(|turn| turn.id == EXEC_TURN_ID)
        .expect("the admitted Exec turn must remain present");
    let timeline = store
        .conversation_timeline(USER_ID, CONVERSATION_ID, 0, 100)
        .unwrap();
    let assistant_count = timeline
        .iter()
        .filter(|item| {
            item.turn_id.as_deref() == Some(EXEC_TURN_ID)
                && item.kind == "assistant_message"
                && item.text_content.as_deref() == Some("exec-core")
        })
        .count();
    let tool_count = timeline
        .iter()
        .filter(|item| {
            item.turn_id.as_deref() == Some(EXEC_TURN_ID)
                && item
                    .payload_json
                    .as_deref()
                    .and_then(|payload| serde_json::from_str::<serde_json::Value>(payload).ok())
                    .and_then(|payload| {
                        payload
                            .get("semanticType")
                            .and_then(serde_json::Value::as_str)
                            .map(str::to_owned)
                    })
                    .as_deref()
                    == Some("tool.call")
        })
        .count();

    assert_eq!(binding.state, "idle");
    assert_eq!(turn.terminal_state.as_deref(), Some("completed"));
    assert_eq!(turn.output_disposition.as_deref(), Some("present"));
    assert_eq!(
        assistant_count, 1,
        "the final assistant item must commit exactly once"
    );
    assert_eq!(
        tool_count, 1,
        "the tool lifecycle must remain on the same Exec turn"
    );
    assert_eq!(observer.rejected.load(Ordering::SeqCst), 0);
    assert_eq!(observer.quarantined.load(Ordering::SeqCst), 0);

    bridge.shutdown();
    assert_eq!(registry.live_group_count(), 0);
}
