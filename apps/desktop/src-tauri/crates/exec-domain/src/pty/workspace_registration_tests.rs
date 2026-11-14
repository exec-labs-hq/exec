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
const CURATED_AGENT: &str = "terminal:curated:droid";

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
        store
            .set_harness_executable_path("user-1", "droid", Some(program.to_str().unwrap()), 1)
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

    /// Admits a terminal worker bound to `pty-worker`, as the engine does before it launches one.
    fn admit(&self, mutation: MutationCapability) -> (String, i64) {
        let now = self.context.clock().now_millis();
        let AdmissionOutcome::Admitted(admission) = self
            .store
            .admit_worker(&AdmitWorker {
                user_id: "user-1",
                thread_id: "thread-1",
                parent_conversation_id: "conversation-1",
                role_id: "role-test",
                role_name: "Tester",
                mutation_capability: mutation,
                planner_capability: false,
                candidate_position: 0,
                interface_mode: InterfaceMode::Terminal,
                harness_id: CURATED_AGENT,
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
        self.store
            .bind_worker_attempt(
                &admission.worker_id,
                admission.generation,
                None,
                Some("pty-worker"),
                now,
            )
            .unwrap();
        (admission.worker_id, admission.generation)
    }

    fn launch_worker(&self, mutating: bool) {
        let (worker_id, generation) = self.admit(if mutating {
            MutationCapability::Mutating
        } else {
            MutationCapability::ReadOnly
        });
        spawn_supervised_worker_with_context(
            &self.context,
            &self.manager,
            self.store.clone(),
            &self.agents,
            "user-1".into(),
            "thread-1".into(),
            "pty-worker".into(),
            CURATED_AGENT.into(),
            Some("QA workspace handoff".into()),
            worker_id,
            generation,
            self.owner(),
            WorkerLaunchContext {
                cwd: None,
                mcp_token: None,
                port_offset: None,
                mutating,
            },
            None,
        )
        .unwrap();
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
async fn curated_fresh_terminal_delivers_prompt_in_validated_worktree() {
    let fixture = Fixture::new();
    operations::sessions::create_agent(
        fixture.context.clone(),
        "user-1".into(),
        fixture.owner(),
        "pty-fresh".into(),
        "thread-1".into(),
        CURATED_AGENT.into(),
        80,
        24,
        Some("QA workspace handoff".into()),
        fixture.manager.clone(),
        fixture.store.clone(),
        fixture.agents.clone(),
        None,
    )
    .await
    .unwrap();
    assert_eq!(fixture.argv().await, vec!["QA workspace handoff"]);
}

#[tokio::test]
async fn antigravity_resume_terminal_registers_the_validated_worktree() {
    let fixture = Fixture::new();
    let sessions = crate::agent_sessions::AgentSessionService::new();
    let launch = fixture
        .agents
        .resolve_managed_session_resume_launch(
            &fixture.store,
            "user-1",
            "antigravity",
            "session-1",
            None,
        )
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
        None,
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
async fn curated_supervised_worker_delivers_prompt_in_validated_worktree() {
    let fixture = Fixture::new();
    fixture.launch_worker(false);
    assert_eq!(fixture.argv().await, vec!["QA workspace handoff"]);
}

#[test]
fn workspace_registration_is_for_antigravity_and_nothing_else() {
    let args = |launch: PtyLaunch| match launch {
        PtyLaunch::Agent { args, .. } => args,
        PtyLaunch::Shell => unreachable!(),
    };
    let cwd = std::path::Path::new("/tmp/workspace with spaces");
    let base = || PtyLaunch::agent("/bin/agent".into(), vec!["go".into()]);
    assert_eq!(
        args(base().with_workspace_registration(AGENT, cwd)),
        ["--add-dir", "/tmp/workspace with spaces", "go"]
    );
    assert_eq!(
        args(base().with_workspace_registration(CURATED_AGENT, cwd)),
        ["go"]
    );
}

#[test]
fn edit_approval_is_for_a_mutating_antigravity_launch_and_nothing_else() {
    let args = |launch: PtyLaunch| match launch {
        PtyLaunch::Agent { args, .. } => args,
        PtyLaunch::Shell => unreachable!(),
    };
    let base = || {
        PtyLaunch::agent(
            "/bin/agent".into(),
            vec!["--prompt-interactive".into(), "go".into()],
        )
    };
    assert_eq!(
        args(base().with_edit_approval(AGENT, true)),
        ["--mode", "accept-edits", "--prompt-interactive", "go"]
    );
    assert_eq!(
        args(base().with_edit_approval(AGENT, false)),
        ["--prompt-interactive", "go"]
    );
    assert_eq!(
        args(base().with_edit_approval("terminal:curated:codex", true)),
        ["--prompt-interactive", "go"],
        "another agent is never given a vendor flag it does not have"
    );
    assert_eq!(
        args(base().with_edit_approval("antigravity-lookalike", true)),
        ["--prompt-interactive", "go"],
        "a custom program never acquires a vendor flag from its name"
    );
}
