use super::*;
use crate::execution_context::{PrincipalProvider, VerifiedPrincipal};
use crate::store::orchestration::{
    AdmissionLimits, AdmissionOutcome, AdmitWorker, InterfaceMode, MutationCapability,
};
use crate::store::Store;
use crate::terminal_agents::TerminalAgentService;
use crate::SystemClock;
use std::os::unix::fs::PermissionsExt;

const AGENT: &str = "terminal:curated:antigravity";

struct NoPrincipal;
impl PrincipalProvider for NoPrincipal {
    fn current_principal(&self) -> Option<VerifiedPrincipal> {
        None
    }
}

#[derive(Default)]
struct Output(Mutex<Vec<u8>>);
impl EventSink for Output {
    fn publish(&self, _: EventScope, event: &str, payload: serde_json::Value) {
        if event.starts_with("pty-data-") {
            self.0
                .lock()
                .unwrap()
                .extend(STANDARD.decode(payload.as_str().unwrap()).unwrap());
        }
    }
}

struct Fixture {
    _root: tempfile::TempDir,
    store: Arc<Store>,
    agents: Arc<TerminalAgentService>,
    manager: Arc<PtyManager>,
    context: Arc<AppContext>,
    output: Arc<Output>,
    cwd: PathBuf,
}

impl Fixture {
    fn new() -> Self {
        let root = tempfile::tempdir().unwrap();
        let cwd = root.path().join("workspace with spaces $(literal)");
        std::fs::create_dir(&cwd).unwrap();
        let program = root.path().join("chosen-vendor-program");
        std::fs::write(
            &program,
            "#!/bin/sh\nprintf '%s\\n' \"$@\"\nprintf '%s\\n' __ARGV_END__\nsleep 1\n",
        )
        .unwrap();
        std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o700)).unwrap();
        let store = Arc::new(crate::store::tests::store_with_conversation());
        let mut thread = store.thread("user-1", "thread-1").unwrap().unwrap();
        thread.worktree_path = cwd.to_string_lossy().into_owned();
        store.upsert_thread("user-1", &thread).unwrap();
        store
            .set_harness_enabled("user-1", "antigravity", true, 1)
            .unwrap();
        store
            .set_harness_executable_path(
                "user-1",
                "antigravity",
                Some(program.to_str().unwrap()),
                1,
            )
            .unwrap();
        let output = Arc::new(Output::default());
        let context = Arc::new(AppContext::new(
            Arc::new(NoPrincipal),
            output.clone(),
            Arc::new(SystemClock),
        ));
        Self {
            _root: root,
            store,
            agents: TerminalAgentService::new(),
            manager: PtyManager::new(),
            context,
            output,
            cwd: cwd.canonicalize().unwrap(),
        }
    }

    async fn argv(&self) -> Vec<String> {
        tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                let output = String::from_utf8(self.output.0.lock().unwrap().clone()).unwrap();
                if output.contains("__ARGV_END__") {
                    return output
                        .lines()
                        .take_while(|line| *line != "__ARGV_END__")
                        .map(str::to_string)
                        .collect();
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("bounded PTY argv capture")
    }

    fn owner(&self) -> SubscriberId {
        SubscriberId::from_authorized_host_id("test-window".into())
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        self.manager.close_all();
    }
}

#[tokio::test]
async fn antigravity_fresh_terminal_registers_the_validated_worktree() {
    let fixture = Fixture::new();
    operations::sessions::create_agent(
        fixture.context.clone(),
        "user-1".into(),
        fixture.owner(),
        "pty-fresh".into(),
        "thread-1".into(),
        AGENT.into(),
        80,
        24,
        Some("QA workspace handoff".into()),
        fixture.manager.clone(),
        fixture.store.clone(),
        fixture.agents.clone(),
    )
    .await
    .unwrap();
    assert_eq!(
        fixture.argv().await,
        vec![
            "--add-dir",
            fixture.cwd.to_str().unwrap(),
            "--prompt-interactive",
            "QA workspace handoff"
        ]
    );
}

#[tokio::test]
async fn antigravity_resume_terminal_registers_the_validated_worktree() {
    let fixture = Fixture::new();
    let sessions = crate::agent_sessions::AgentSessionService::new();
    let launch = fixture
        .agents
        .resolve_resume_launch(&fixture.store, "user-1", "antigravity", "session-1")
        .unwrap();
    let ticket = sessions
        .tickets
        .issue("user-1", "thread-1", "antigravity", "session-1", launch);
    operations::sessions::create_agent_session(
        fixture.context.clone(),
        "user-1".into(),
        fixture.owner(),
        "pty-resume".into(),
        ticket.ticket_id.clone(),
        80,
        24,
        fixture.manager.clone(),
        fixture.store.clone(),
        sessions,
    )
    .await
    .unwrap();
    assert_eq!(
        fixture.argv().await,
        vec![
            "--add-dir",
            fixture.cwd.to_str().unwrap(),
            "--conversation",
            "session-1"
        ]
    );
}

#[tokio::test]
async fn antigravity_supervised_worker_registers_the_validated_worktree() {
    let fixture = Fixture::new();
    let now = fixture.context.clock().now_millis();
    let AdmissionOutcome::Admitted(admission) = fixture
        .store
        .admit_worker(&AdmitWorker {
            user_id: "user-1",
            thread_id: "thread-1",
            parent_conversation_id: "conversation-1",
            role_id: "role-test",
            role_name: "Tester",
            mutation_capability: MutationCapability::ReadOnly,
            planner_capability: false,
            candidate_position: 0,
            interface_mode: InterfaceMode::Terminal,
            harness_id: AGENT,
            model_id: None,
            model_effort: None,
            title: "Task",
            task: "QA workspace handoff",
            delegation_receipt_id: None,
            limits: AdmissionLimits {
                max_active_workers: 4,
                max_active_mutation_workers: 1,
                delegation_enabled: true,
            },
            now_ms: now,
        })
        .unwrap()
    else {
        panic!("worker admitted");
    };
    fixture
        .store
        .bind_worker_attempt(
            &admission.worker_id,
            admission.generation,
            None,
            Some("pty-worker"),
            now,
        )
        .unwrap();
    spawn_supervised_worker(
        &fixture.context,
        &fixture.manager,
        fixture.store.clone(),
        &fixture.agents,
        "user-1".into(),
        "thread-1".into(),
        "pty-worker".into(),
        AGENT.into(),
        Some("QA workspace handoff".into()),
        admission.worker_id,
        admission.generation,
        fixture.owner(),
        None,
        None,
    )
    .unwrap();
    assert_eq!(
        fixture.argv().await,
        vec![
            "--add-dir",
            fixture.cwd.to_str().unwrap(),
            "--prompt-interactive",
            "QA workspace handoff"
        ]
    );
}
