//! Restart delivery uses the production executor and the ordinary lazy resume.
use crate::orchestration_engine::executor_harness::HarnessManagedExecutor;
use crate::orchestration_engine::executor_managed::{ManagedExecutor, ManagedLaunchRequest};
use crate::orchestration_engine::executor_select::ExecutorError;
use crate::orchestration_engine::executor_select::SwarmExecutors;
use crate::orchestration_engine::tests::setup;
use crate::orchestration_engine::OrchestrationEngine;
use exec_domain::harness_host::protocol::{
    AcknowledgedResult, HarnessResponse, SessionReadyResult,
};
use exec_domain::harness_host::runtime::{test_support::install_scripted_peer, HarnessHostRuntime};
use exec_domain::orchestration::message::{
    Authority, MessageKind, Relation, SenderKind, SystemEvent,
};
use exec_domain::orchestration::types::OrchestrationAccess;
use exec_domain::store::ledger::{
    AppendItem, BeginUserTurn, ContentOrigin, ItemKind, ItemSource, NewTurn,
};
use exec_domain::store::mcp_capabilities::CapabilityGrant;
use exec_domain::store::orchestration::{insert_message, NewMessage, Sender};
use exec_domain::tasks::TaskService;
use std::sync::{Arc, Mutex};

struct ObservedExecutor {
    real: Arc<HarnessManagedExecutor>,
    failure: Mutex<Option<String>>,
}
impl ManagedExecutor for ObservedExecutor {
    fn create_session(
        &self,
        request: &ManagedLaunchRequest,
        now: i64,
    ) -> Result<String, ExecutorError> {
        self.real.create_session(request, now)
    }
    fn deliver_prompt(&self, cid: &str, prompt: &str, now: i64) -> Result<(), ExecutorError> {
        let result = self.real.deliver_prompt(cid, prompt, now);
        if let Err(error) = &result {
            *self.failure.lock().unwrap() = Some(format!("{}: {}", error.code, error.message));
        }
        result
    }
    fn is_quiescent(&self, cid: &str) -> Result<bool, ExecutorError> {
        self.real.is_quiescent(cid)
    }
    fn stop_session(&self, cid: &str, interrupt: bool) -> Result<(), ExecutorError> {
        self.real.stop_session(cid, interrupt)
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn personal_root_restart_pending_mail_lazy_resumes_fresh_grant_after_stale_turn() {
    use exec_domain::store::ledger::{BindNativeSession, NewConversationBinding};
    use exec_domain::store::orchestration::ControlRunRequest;
    let mut h = setup();
    let now = chrono::Utc::now().timestamp_millis();
    let tmp = tempfile::tempdir().unwrap();
    let tasks = Arc::new(TaskService::new(tmp.path().join("tasks")).unwrap());
    let thread_id = uuid::Uuid::new_v4().to_string();
    h.root_conv = uuid::Uuid::new_v4().to_string();
    let thread = tasks
        .create_personal_conversation(
            &h.store,
            NewConversationBinding {
                id: &h.root_conv,
                thread_id: &thread_id,
                user_id: "user-1",
                title: "Restart",
                title_source: "generated",
                harness_id: "codex",
                selected_model_id: None,
                adapter_version: None,
                transcript_protocol: "v2",
                now: now / 1000,
            },
        )
        .unwrap();
    let scope = std::path::PathBuf::from(&thread.worktree_path);
    h.store
        .bind_native_session(BindNativeSession {
            user_id: "user-1",
            conversation_id: &h.root_conv,
            native_session_id: Some("saved-native-id"),
            selected_model_id: None,
            adapter_version: Some("test"),
            binding_generation: 1,
            terminal_assistant_contract: "required",
            native_reconciliation: "full",
            now: now / 1000,
        })
        .unwrap();
    h.run_id = h
        .store
        .ensure_control_run(ControlRunRequest {
            user_id: "user-1",
            thread_id: &thread_id,
            conversation_id: &h.root_conv,
            objective: "Restart",
            now_ms: now,
        })
        .unwrap()
        .run_id;
    let old = h
        .store
        .issue_conversation_capability(
            "user-1",
            &thread_id,
            &h.root_conv,
            &CapabilityGrant {
                run_id: Some(h.run_id.clone()),
                orchestration: OrchestrationAccess::Delegate,
                deadline_at_ms: now + 60_000,
            },
            now,
        )
        .unwrap();
    h.store
        .begin_user_turn(BeginUserTurn {
            item: AppendItem {
                id: "old-human",
                conversation_id: &h.root_conv,
                user_id: "user-1",
                source: ItemSource::User,
                kind: ItemKind::UserMessage,
                native_event_id: None,
                turn_id: None,
                parent_item_id: None,
                content_origin: ContentOrigin::HumanProvided,
                rights_basis: "user_authored",
                text_content: Some("Continue the investigation"),
                payload_json: None,
                now: now / 1000,
            },
            turn: NewTurn {
                id: "stale-open-turn",
                conversation_id: &h.root_conv,
                user_item_id: "old-human",
                native_turn_id: Some("old-native-turn"),
                harness_id: "codex",
                model_id: None,
                adapter_version: Some("test"),
                now: now / 1000,
            },
        })
        .unwrap();
    let root: String = h
        .store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT id FROM orchestration_workers WHERE run_id=?1 AND parent_worker_id IS NULL",
            [&h.run_id],
            |r| r.get(0),
        )
        .unwrap();
    insert_message(
        &h.store.lock_connection().unwrap(),
        &NewMessage {
            run_id: &h.run_id,
            from: Sender {
                kind: SenderKind::System,
                worker_id: None,
                generation: None,
                path: "system",
            },
            to_worker_id: &root,
            to_path: "/root",
            relation: Relation::System,
            kind: MessageKind::Status,
            authority: Authority::Advisory,
            re_message_id: None,
            interrupt: false,
            outcome: None,
            metrics_json: None,
            text: "The child was interrupted.",
            artifacts_json: "[]",
            idempotency_key: "restart-notice",
            event: Some(SystemEvent::Settled),
            about_worker_id: Some(&root),
            result_source: None,
            report_id: None,
            now_ms: now,
        },
    )
    .unwrap();
    h.store.orchestration_reconcile(now + 1).unwrap();
    h.store.reconcile_orchestration_on_startup(now + 1).unwrap();
    assert!(h.store.latest_open_turn_id(&h.root_conv).unwrap().is_none());
    let harness = Arc::new(HarnessHostRuntime::new(
        h.store.clone(),
        tmp.path().join("artifacts"),
        None,
        "test".into(),
    ));
    let ready:SessionReadyResult=serde_json::from_value(serde_json::json!({"op":"session.ready","reused":false,
        "binding":{"sessionId":h.root_conv,"threadId":thread_id,"harnessId":"codex","nativeSessionId":"saved-native-id",
          "modelId":null,"worktreePath":scope,"adapterVersion":"test","bindingGeneration":2,"phase":"ready"},
        "capabilities":{"authentication":"both","modelSelection":"new_session","commandDiscovery":"dynamic","executableCommands":true,
          "approvals":"native_interactive","persistentSessions":true,"interrupt":true,"questions":true,"pluginsOrExtensions":true,
          "terminalAssistantContract":"required","nativeReconciliation":"full"},"models":[],"commands":[]})).unwrap();
    let ack = || {
        Ok(HarnessResponse::AcknowledgedResult(AcknowledgedResult {
            op: "acknowledged".into(),
            session_id: Some(h.root_conv.clone()),
        }))
    };
    let (_requests, operations) = install_scripted_peer(
        &harness,
        "user-1",
        vec![Ok(HarnessResponse::SessionReadyResult(ready)), ack(), ack()],
    );
    let executor = HarnessManagedExecutor::new(
        h.store.clone(),
        harness,
        tasks,
        tokio::runtime::Handle::current(),
    );
    let executor = Arc::new(ObservedExecutor {
        real: executor,
        failure: Mutex::new(None),
    });
    let engine = OrchestrationEngine::new(
        h.store.clone(),
        h.service.clone(),
        SwarmExecutors::new(executor.clone(), h.terminal.clone()),
        None,
    );
    assert_eq!(
        tokio::task::spawn_blocking(move || engine.delivery_pump_pass(now + 3_000))
            .await
            .unwrap()
            .unwrap(),
        1,
        "{:?}; operations={:?}",
        executor.failure.lock().unwrap(),
        operations.lock().unwrap()
    );
    let ops = operations
        .lock()
        .unwrap()
        .iter()
        .map(|(_, op)| op.clone())
        .collect::<Vec<_>>();
    assert_eq!(ops.first().map(String::as_str), Some("session.resume"));
    assert!(ops.iter().any(|op| op == "session.send"));
    assert!(!ops.iter().any(|op| op == "session.create"));
    assert!(h
        .store
        .verify_conversation_capability(&old, now + 3_001)
        .unwrap()
        .is_none());
    let db = h.store.lock_connection().unwrap();
    let (phase,generation,run,access,revoked,old_turn):(String,i64,String,String,bool,String)=db.query_row(
        "SELECT worker.turn_phase,worker.current_generation,worker.run_id,cap.orchestration,cap.revoked_at_ms IS NOT NULL,
          (SELECT terminal_state FROM conversation_turns WHERE id='stale-open-turn')
         FROM orchestration_workers worker JOIN mcp_conversation_capabilities cap ON cap.conversation_id=?2 WHERE worker.id=?1",
        (&root,&h.root_conv),|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?,r.get(5)?)),
    ).unwrap();
    assert_eq!(
        (
            phase.as_str(),
            generation,
            run.as_str(),
            access.as_str(),
            revoked,
            old_turn.as_str()
        ),
        (
            "running",
            1,
            h.run_id.as_str(),
            "delegate",
            false,
            "interrupted"
        )
    );
}
