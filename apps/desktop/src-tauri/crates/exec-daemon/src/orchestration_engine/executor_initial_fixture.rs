//! Native T5 and managed executor over a scripted Core peer; no provider runs.
pub(super) use super::super::super::tests::NOW;
use super::super::super::tests::{item, setup, Harness};
use super::super::super::worker_issuer;
use super::{HarnessManagedExecutor, ManagedExecutor};
use exec_domain::harness_host::protocol::{
    AcknowledgedResult, HarnessResponse, SessionReadyResult,
};
use exec_domain::harness_host::runtime::{
    test_support::{install_scripted_peer, RequestOperations},
    HarnessHostRuntime, HarnessRequestDiagnostics,
};
use exec_domain::orchestration::service::DelegateRequest;
use exec_domain::store::ledger::NewConversationBinding;
use exec_domain::store::orchestration::{Bind, ControlRunRequest, StopMode};
use exec_domain::tasks::TaskService;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    mpsc, Arc, Mutex,
};
use std::time::Duration;

pub struct Barrier {
    entered: mpsc::SyncSender<()>,
    released: Mutex<mpsc::Receiver<()>>,
    once: AtomicBool,
}
impl HarnessRequestDiagnostics for Barrier {
    fn request_admitted(&self) {
        if self.once.swap(false, Ordering::SeqCst) {
            self.entered.send(()).unwrap();
            self.released
                .lock()
                .unwrap()
                .recv_timeout(Duration::from_secs(5))
                .unwrap();
        }
    }
}

pub struct Fixture {
    pub h: Harness,
    pub root: String,
    pub thread: String,
    pub worker: String,
    pub cid: String,
    pub native: Arc<HarnessManagedExecutor>,
    pub runtime: Arc<HarnessHostRuntime>,
    pub entered: mpsc::Receiver<()>,
    pub release: mpsc::SyncSender<()>,
    pub operations: RequestOperations,
    pub scope_path: String,
    pub member_scope: exec_domain::store::mcp_capabilities::ConversationScope,
    pub engine: Arc<super::super::super::OrchestrationEngine>,
    _tmp: tempfile::TempDir,
}
impl Fixture {
    pub fn new(personal: bool, barrier: bool) -> Self {
        Self::with_mutation(personal, barrier, true)
    }
    pub fn with_mutation(personal: bool, barrier: bool, mutating: bool) -> Self {
        let h = setup();
        let tmp = tempfile::tempdir().unwrap();
        let tasks = Arc::new(TaskService::new(tmp.path().join("tasks")).unwrap());
        let (root, thread, scope_path) = if personal {
            let id = uuid::Uuid::new_v4().to_string();
            let thread = tasks
                .create_personal_conversation(
                    &h.store,
                    NewConversationBinding {
                        id: &id,
                        thread_id: &id,
                        user_id: "user-1",
                        title: "Personal",
                        title_source: "user",
                        harness_id: "codex",
                        selected_model_id: None,
                        adapter_version: None,
                        transcript_protocol: "v2",
                        now: NOW / 1000,
                    },
                )
                .unwrap();
            h.store
                .ensure_control_run(ControlRunRequest {
                    user_id: "user-1",
                    thread_id: &id,
                    conversation_id: &id,
                    objective: "Personal",
                    now_ms: NOW,
                })
                .unwrap();
            (id.clone(), id, thread.worktree_path)
        } else {
            h.store
                .lock_connection()
                .unwrap()
                .execute(
                    "UPDATE threads SET worktree_path=?1 WHERE id='thread-1'",
                    [tmp.path().to_str().unwrap()],
                )
                .unwrap();
            (
                h.root_conv.clone(),
                "thread-1".into(),
                tmp.path().to_str().unwrap().into(),
            )
        };
        h.store
            .set_conversation_swarm_enabled("user-1", &root, true)
            .unwrap();
        h.store
            .set_harness_enabled(
                "user-1",
                if mutating { "antigravity_cli" } else { "codex" },
                true,
                NOW / 1000,
            )
            .unwrap();
        let mut request = item("initial", "Change one document");
        request.role = Some(if mutating { "implementer" } else { "reviewer" }.into());
        request.agent = Some(if mutating { "antigravity_cli" } else { "codex" }.into());
        let accepted = h
            .service
            .delegate(
                &root,
                &DelegateRequest {
                    items: vec![request],
                    window: None,
                },
                NOW,
            )
            .unwrap();
        let worker = accepted.receipts[0].worker_id.clone();
        let (entered_tx, entered) = mpsc::sync_channel(1);
        let (release, released) = mpsc::sync_channel(1);
        let mut runtime = HarnessHostRuntime::new(
            h.store.clone(),
            tmp.path().join("artifacts"),
            None,
            "test".into(),
        );
        if barrier {
            runtime.request_diagnostics = Arc::new(Barrier {
                entered: entered_tx,
                released: Mutex::new(released),
                once: AtomicBool::new(true),
            });
        }
        let runtime = Arc::new(runtime);
        let native = HarnessManagedExecutor::new(
            h.store.clone(),
            runtime.clone(),
            tasks,
            tokio::runtime::Handle::current(),
        );
        let engine = super::super::super::OrchestrationEngine::new(
            h.store.clone(),
            h.service.clone(),
            super::super::super::executor_select::SwarmExecutors::new(
                native.clone(),
                h.terminal.clone(),
            ),
            None,
        );
        assert_eq!(engine.launch_pass(NOW + 1).unwrap(), 1);
        let cid: String = h.store.lock_connection().unwrap().query_row(
            "SELECT child_conversation_id FROM orchestration_worker_attempts WHERE worker_id=?1 AND generation=1",
            [&worker], |row| row.get(0),
        ).unwrap();
        let Bind::Bound { secret } =
            worker_issuer::bind_and_issue(&h.store, &worker, 1, &cid, None, true, NOW + 2).unwrap()
        else {
            panic!("T5 did not bind")
        };
        native.bind_token(&cid, secret.as_deref());
        let member_scope = h
            .store
            .verify_conversation_capability(secret.as_deref().unwrap(), NOW + 2)
            .unwrap()
            .unwrap();
        let (_, operations) = install_scripted_peer(&runtime, "user-1", vec![]);
        Self {
            h,
            root,
            thread,
            worker,
            cid,
            native,
            runtime,
            entered,
            release,
            operations,
            scope_path,
            member_scope,
            engine,
            _tmp: tmp,
        }
    }
    pub fn peer(&mut self, responses: Vec<HarnessResponse>) {
        self.operations = install_scripted_peer(
            &self.runtime,
            "user-1",
            responses.into_iter().map(Ok).collect(),
        )
        .1;
    }
    pub fn ready(&self) -> HarnessResponse {
        let harness = self
            .h
            .store
            .conversation_binding("user-1", &self.cid)
            .unwrap()
            .unwrap()
            .harness_id;
        let ready: SessionReadyResult = serde_json::from_value(serde_json::json!({
            "op":"session.ready","reused":false,
            "binding":{"sessionId":self.cid,"threadId":self.thread,"harnessId":harness,
              "nativeSessionId":"native-initial","modelId":null,"worktreePath":self.scope_path,
              "adapterVersion":"test","bindingGeneration":1,"phase":"ready"},
            "capabilities":{"authentication":"both","modelSelection":"new_session","commandDiscovery":"dynamic",
              "executableCommands":true,"approvals":"native_interactive","persistentSessions":true,"interrupt":true,
              "questions":true,"pluginsOrExtensions":true,"terminalAssistantContract":"required","nativeReconciliation":"full"},
            "models":[],"commands":[]
        })).unwrap();
        HarnessResponse::SessionReadyResult(ready)
    }
    pub fn ack(&self) -> HarnessResponse {
        HarnessResponse::AcknowledgedResult(AcknowledgedResult {
            op: "acknowledged".into(),
            session_id: Some(self.cid.clone()),
        })
    }
    pub fn intent(&self) {
        self.h
            .service
            .stop(&self.root, "/root/initial", StopMode::Stop, NOW + 3)
            .unwrap();
    }
    pub fn settle(&self) {
        self.h
            .store
            .settle_confirmed_worker_stop(&self.worker, 1, NOW + 4)
            .unwrap();
    }
    pub fn state(&self) -> (String, String, i64, i64) {
        self.h.store.lock_connection().unwrap().query_row(
            "SELECT a.state,c.state,(SELECT COUNT(*) FROM conversation_turns WHERE conversation_id=c.id),
              (SELECT COUNT(*) FROM worktree_write_leases WHERE holder_worker_id=w.id)
             FROM orchestration_workers w JOIN orchestration_worker_attempts a ON a.worker_id=w.id
             AND a.generation=w.current_generation JOIN conversations c ON c.id=a.child_conversation_id WHERE w.id=?1",
            [&self.worker], |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?)),
        ).unwrap()
    }
}
