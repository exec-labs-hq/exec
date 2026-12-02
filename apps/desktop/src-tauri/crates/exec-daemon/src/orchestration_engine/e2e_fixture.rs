//! A real hub on a real `mcp.sock`, a real SQLite ledger, a real git worktree, and the
//! orchestration engine over scripted executors. Agents are real socket clients.

use std::path::PathBuf;
use std::sync::Arc;
use std::thread::JoinHandle;

use exec_domain::cloud_api::orchestration::{Role, RoleCandidate};
use exec_domain::orchestration::service::{OrchestrationService, Ports};
use exec_domain::orchestration::types::OrchestrationAccess;
use exec_domain::orchestration::worktree_port::RsiWorktrees;
use exec_domain::paths::VisibleRoots;
use exec_domain::store::mcp_capabilities::CapabilityGrant;
use exec_domain::store::orchestration::ControlRunRequest;
use exec_domain::store::Store;
use exec_domain::SystemClock;
use exec_mcp_hub::Hub;

use super::executor_select::SwarmExecutors;
use super::tests::{FakeManaged, FakeSources, FakeTerminal};
use super::OrchestrationEngine;
use crate::mcp::{LoopsProvider, OrchestrationProvider, StoreAuthority};
use crate::supervise::Shutdown;

pub(super) const USER: &str = "user-1";

pub(super) struct E2e {
    pub store: Arc<Store>,
    pub engine: Arc<OrchestrationEngine>,
    pub managed: Arc<FakeManaged>,
    pub terminal: Arc<FakeTerminal>,
    pub sources: Arc<FakeSources>,
    pub parent: PathBuf,
    pub roots: VisibleRoots,
    pub run_id: String,
    pub socket: PathBuf,
    pub root_token: String,
    shutdown: Arc<Shutdown>,
    listener: Option<JoinHandle<()>>,
    _runtime: tokio::runtime::Runtime,
    _home: tempfile::TempDir,
}

pub(super) use super::e2e_client::{refusal_code, McpAgentClient};
pub(super) use super::e2e_repo::{git, init_parent, write, LIB_V1};

pub(super) fn now() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

impl E2e {
    pub(super) fn new() -> Self {
        Self::build(false)
    }

    pub(super) fn with_loops_provider() -> Self {
        Self::build(true)
    }

    fn build(include_loops_provider: bool) -> Self {
        let home = tempfile::tempdir().unwrap();
        let roots = VisibleRoots::from_home(home.path());
        let parent = init_parent(&roots);
        let store = Arc::new(Store::open_in_memory().unwrap());
        store
            .lock_connection()
            .unwrap()
            .execute_batch(&format!(
                "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('{USER}','u@example.com',1,1);
                 INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at) VALUES('repo-1','{USER}','demo','local','{p}','main',1,1);
                 INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path) VALUES('thread-1','repo-1','{USER}','Swarm',1,1,1,'main','{p}');
                 INSERT INTO conversations(id,thread_id,user_id,title,harness_id,title_source,created_at,updated_at,swarm_enabled) VALUES('conv-root','thread-1','{USER}','Swarm','codex','generated',1,1,1);",
                p = parent.display()
            ))
            .unwrap();
        let control = store
            .ensure_control_run(ControlRunRequest {
                user_id: USER,
                thread_id: "thread-1",
                conversation_id: "conv-root",
                objective: "Swarm",
                now_ms: now(),
            })
            .unwrap();
        let root_token = store
            .issue_conversation_capability(
                USER,
                "thread-1",
                "conv-root",
                &CapabilityGrant {
                    run_id: Some(control.run_id.clone()),
                    orchestration: OrchestrationAccess::Delegate,
                    deadline_at_ms: now() + 3_600_000,
                },
                now(),
            )
            .unwrap();
        let runtime = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(1)
            .enable_all()
            .build()
            .unwrap();
        let sources = Arc::new(FakeSources::default());
        let runtime_port = Arc::new(E2eRuntime::default());
        let service = OrchestrationService::new(
            store.clone(),
            Ports {
                sources: sources.clone(),
                runtime: runtime_port.clone(),
                worktrees: Arc::new(RsiWorktrees::new(runtime.handle().clone())),
            },
        );
        let clock = Arc::new(SystemClock);
        let hub = Hub::new();
        hub.set_authority(StoreAuthority::new(store.clone(), clock.clone()));
        hub.registry()
            .register(OrchestrationProvider::new(service.clone(), clock.clone()))
            .unwrap();
        if include_loops_provider {
            hub.registry()
                .register(LoopsProvider::with_swarm(
                    store.clone(),
                    clock,
                    Arc::new(exec_domain::event_sink::NullEventSink),
                    service.clone(),
                ))
                .unwrap();
        }
        let socket = home.path().join("mcp.sock");
        let shutdown = Shutdown::new();
        let listener = crate::mcp::spawn(socket.clone(), hub, shutdown.clone()).unwrap();
        let managed = Arc::new(FakeManaged::default());
        let terminal = Arc::new(FakeTerminal::default());
        let executors = SwarmExecutors::new(managed.clone(), terminal.clone());
        let engine = OrchestrationEngine::new(
            store.clone(),
            service,
            executors,
            Some(roots.worktrees.clone()),
        );
        let _ = runtime_port.engine.set(engine.clone());
        Self {
            store,
            engine,
            managed,
            terminal,
            sources,
            parent,
            roots,
            run_id: control.run_id,
            socket,
            root_token,
            shutdown,
            listener: Some(listener),
            _runtime: runtime,
            _home: home,
        }
    }

    /// Add a Settings role whose only candidate is `agent`, in the mode that agent runs in.
    pub(super) fn add_role(&self, slug: &str, agent: &str, mutating: bool) {
        let terminal = agent == "droid" || agent.starts_with("terminal:");
        self.sources.custom_roles.lock().unwrap().push(Role {
            id: slug.into(),
            built_in: false,
            slug: slug.into(),
            name: slug.into(),
            summary: "s".into(),
            instructions: "i".into(),
            mutation_capability: if mutating { "mutating" } else { "read_only" }.into(),
            planner_capability: false,
            can_delegate: false,
            skill_id: None,
            candidates: vec![RoleCandidate {
                position: 0,
                interface_mode: if terminal { "terminal" } else { "managed" }.into(),
                harness_id: agent.into(),
                model_id: None,
                model_effort: None,
            }],
            route_customized: false,
            route_degraded: false,
        });
    }

    pub(super) fn tick(&self) {
        self.engine.tick(now()).unwrap();
    }

    pub(super) fn root(&self) -> McpAgentClient {
        McpAgentClient::connect(&self.socket, &self.root_token)
    }

    /// The conversation a worker at `path` runs in, once the engine has launched it.
    pub(super) fn conversation_of(&self, path: &str) -> String {
        self.worker_column(path, "(SELECT child_conversation_id FROM orchestration_worker_attempts a WHERE a.worker_id = w.id AND a.generation = w.current_generation)")
    }

    pub(super) fn worker_column(&self, path: &str, column: &str) -> String {
        self.store
            .lock_connection()
            .unwrap()
            .query_row(
                &format!("SELECT CAST(COALESCE({column}, '') AS TEXT) FROM orchestration_workers w WHERE w.path = ?1 OR '/root/' || w.name = ?1"),
                [path],
                |row| row.get(0),
            )
            .unwrap_or_else(|e| panic!("no worker {path}: {e}"))
    }

    /// A client for a bound worker. Binding minted its secret and stored only a hash, so
    /// the scripted executor stands in for the launcher and re-issues the same access.
    pub(super) fn worker(&self, path: &str) -> McpAgentClient {
        McpAgentClient::connect(&self.socket, &self.worker_token(path))
    }

    pub(super) fn worker_token(&self, path: &str) -> String {
        let conversation = self.conversation_of(path);
        let (run, access): (Option<String>, String) = self
            .store
            .lock_connection()
            .unwrap()
            .query_row(
                "SELECT run_id, orchestration FROM mcp_conversation_capabilities WHERE conversation_id = ?1",
                [&conversation],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap_or_else(|e| panic!("no capability for {path}: {e}"));
        let orchestration = if access == "delegate" {
            OrchestrationAccess::Delegate
        } else {
            OrchestrationAccess::Member
        };
        self.store
            .issue_conversation_capability(
                USER,
                "thread-1",
                &conversation,
                &CapabilityGrant {
                    run_id: run,
                    orchestration,
                    deadline_at_ms: now() + 3_600_000,
                },
                now(),
            )
            .unwrap()
    }
}

impl Drop for E2e {
    fn drop(&mut self) {
        self.shutdown.request();
        if let Some(listener) = self.listener.take() {
            let _ = listener.join();
        }
    }
}

#[derive(Default)]
struct E2eRuntime {
    engine: std::sync::OnceLock<Arc<OrchestrationEngine>>,
}
impl exec_domain::orchestration::service::AgentRuntime for E2eRuntime {
    fn sweep_stops(&self) {}
    fn settle_stops(&self) {
        if let Some(engine) = self.engine.get() {
            let _ = engine.close_pass(now());
        }
    }
    fn settle_workers(&self) {
        if let Some(engine) = self.engine.get() {
            let now_ms = now();
            if engine.settle_pass(now_ms).unwrap_or(0) > 0 {
                let _ = engine.admit_pass(now_ms);
            }
        }
    }
}
