use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::{Arc, Mutex};

use exec_domain::cloud_api::orchestration::Role;
use exec_domain::orchestration::builtins::built_in_roles;
use exec_domain::orchestration::delegate_item::DelegateItem;
use exec_domain::orchestration::message::{MessageKind, Outcome};
use exec_domain::orchestration::outgoing::Outgoing;
use exec_domain::orchestration::refusal::ServiceRefusal;
use exec_domain::orchestration::role_resolver::{AgentView, EligibilityView, RoleDirectory};
use exec_domain::orchestration::service::{
    AgentRuntime, DelegateRequest, DelegationSettings, DelegationSources, OrchestrationService,
    Ports, PromoteFiles, SwarmWorktrees,
};
use exec_domain::orchestration::types::SwarmIsolation;
use exec_domain::store::orchestration::{Audience, ControlRunRequest, InterfaceMode};
use exec_domain::store::Store;

use super::executor_managed::{
    InjectMessageRequest, InjectOutcome, ManagedExecutor, ManagedLaunchRequest,
};
use super::executor_select::{ExecutorError, SwarmExecutors};
pub(super) use super::fake_terminal::FakeTerminal;
use super::OrchestrationEngine;

pub(super) const NOW: i64 = 1_760_000_000_000;

#[derive(Default)]
pub(super) struct FakeManaged {
    pub created: Mutex<Vec<ManagedLaunchRequest>>,
    pub by_key: Mutex<HashMap<String, String>>,
    pub prompts: Mutex<Vec<(String, String)>>,
    pub injected: Mutex<Vec<InjectMessageRequest>>,
    pub stopped: Mutex<Vec<(String, bool)>>,
    pub expected_turn_ids: Mutex<HashMap<String, String>>,
    pub cap_active_at_prompt: Mutex<Vec<bool>>,
    pub not_quiescent: Mutex<HashSet<String>>,
    pub open_turns: Mutex<HashSet<String>>,
    pub fail_next_outage: Mutex<u32>,
    pub fail_next_prompt: Mutex<u32>,
    /// Prompts the Host refuses because it is full, before the session is attached.
    pub host_full_prompts: Mutex<u32>,
    /// The Host reads as full, so no bind should be attempted.
    pub host_full: Mutex<bool>,
    store: Mutex<Option<Arc<Store>>>,
}

const CAP_CHECK_SQL: &str = "SELECT 1 FROM mcp_conversation_capabilities WHERE conversation_id=?1 AND revoked_at_ms IS NULL";

impl ManagedExecutor for FakeManaged {
    fn has_session_room(&self, _: &str, _: &str) -> bool {
        !*self.host_full.lock().unwrap()
    }

    fn create_session(&self, req: &ManagedLaunchRequest, _: i64) -> Result<String, ExecutorError> {
        let mut outage = self.fail_next_outage.lock().unwrap();
        if *outage > 0 {
            *outage -= 1;
            return Err(ExecutorError::provider_outage("outage", "outage"));
        }
        let mut by_key = self.by_key.lock().unwrap();
        if let Some(existing) = by_key.get(&req.request_key) {
            return Ok(existing.clone());
        }
        by_key.insert(req.request_key.clone(), req.conversation_id.clone());
        self.created.lock().unwrap().push(req.clone());
        Ok(req.conversation_id.clone())
    }

    fn deliver_prompt(&self, cid: &str, prompt: &str, _: i64) -> Result<(), ExecutorError> {
        let mut full = self.host_full_prompts.lock().unwrap();
        if *full > 0 {
            *full -= 1;
            return Err(ExecutorError::capacity_wait("full"));
        }
        drop(full);
        let mut fail_p = self.fail_next_prompt.lock().unwrap();
        if *fail_p > 0 {
            *fail_p -= 1;
            return Err(ExecutorError::provider_outage("prompt_failed", "failed"));
        }
        drop(fail_p);
        if let Some(store) = self.store.lock().unwrap().as_ref() {
            let conn = store.lock_connection().unwrap();
            let cap = conn.query_row(CAP_CHECK_SQL, (cid,), |_| Ok(true)).is_ok();
            self.cap_active_at_prompt.lock().unwrap().push(cap);
        }
        let pair = (cid.to_string(), prompt.to_string());
        self.prompts.lock().unwrap().push(pair);
        Ok(())
    }

    fn inject_message(
        &self,
        req: &InjectMessageRequest,
        _: i64,
    ) -> Result<InjectOutcome, ExecutorError> {
        let map = self.expected_turn_ids.lock().unwrap();
        let exp = req.expected_turn_id.as_deref();
        if exp.is_some_and(|e| map.get(&req.conversation_id).is_some_and(|a| a != e)) {
            return Ok(InjectOutcome::TurnMismatch);
        }
        drop(map);
        self.injected.lock().unwrap().push(req.clone());
        Ok(InjectOutcome::Delivered)
    }

    fn is_quiescent(&self, cid: &str) -> Result<bool, ExecutorError> {
        Ok(!self.not_quiescent.lock().unwrap().contains(cid))
    }

    fn has_open_turn(&self, cid: &str) -> Result<bool, ExecutorError> {
        Ok(self.open_turns.lock().unwrap().contains(cid))
    }

    fn is_turn_quiescent(&self, cid: &str) -> Result<bool, ExecutorError> {
        Ok(!self.not_quiescent.lock().unwrap().contains(cid))
    }

    fn stop_session(&self, cid: &str, graceful: bool) -> Result<(), ExecutorError> {
        self.stopped
            .lock()
            .unwrap()
            .push((cid.to_string(), graceful));
        Ok(())
    }
}

#[derive(Default)]
pub(super) struct FakeSources {
    pub custom_roles: Mutex<Vec<Role>>,
}

impl DelegationSources for FakeSources {
    fn settings(&self, _: &Audience) -> Result<DelegationSettings, ServiceRefusal> {
        Ok(DelegationSettings {
            delegation_enabled: true,
            rsi_swarm_enabled: true,
            machine_running_ceiling: 16,
        })
    }
    fn directory(&self, _: &Audience) -> Result<RoleDirectory, ServiceRefusal> {
        Ok(RoleDirectory {
            builtin: built_in_roles(),
            organization: self.custom_roles.lock().unwrap().clone(),
            skill_bodies: BTreeMap::new(),
        })
    }
    fn eligibility(&self, _: &Audience) -> Result<EligibilityView, ServiceRefusal> {
        let mk = |id: &str, mode, has_tools| AgentView {
            id: id.into(),
            mode,
            has_tools,
            not_ready: None,
            models: vec![],
        };
        Ok(EligibilityView {
            agents: vec![
                mk("opencode", InterfaceMode::Managed, true),
                mk("codex", InterfaceMode::Managed, true),
                mk("claude_code", InterfaceMode::Managed, true),
                mk("pi", InterfaceMode::Managed, true),
                mk("terminal:curated:codex", InterfaceMode::Terminal, true),
                mk("droid", InterfaceMode::Terminal, false),
            ],
        })
    }
}

/// Stands in for the daemon's runtime and records what it was asked to tell the Console.
#[derive(Default)]
pub(super) struct NoopPorts {
    /// The run of every "a worker changed" notice, in order.
    pub changed: Mutex<Vec<String>>,
}
impl AgentRuntime for NoopPorts {
    fn sweep_stops(&self) {}
    fn settle_stops(&self) {}
    fn notify_changed(&self, run_id: &str) {
        self.changed.lock().unwrap().push(run_id.to_string());
    }
}
impl SwarmWorktrees for NoopPorts {
    fn snapshot(&self, _: &str, _: &str) -> Result<String, ServiceRefusal> {
        Ok("c".repeat(40))
    }
    fn promote(&self, _: &PromoteFiles<'_>) -> Result<u32, ServiceRefusal> {
        Ok(1)
    }
    fn prune(&self, _: &str, _: &str) -> Result<(), ServiceRefusal> {
        Ok(())
    }
}

pub(super) struct Harness {
    pub store: Arc<Store>,
    pub service: OrchestrationService,
    pub engine: Arc<OrchestrationEngine>,
    pub managed: Arc<FakeManaged>,
    pub terminal: Arc<FakeTerminal>,
    pub sources: Arc<FakeSources>,
    pub runtime: Arc<NoopPorts>,
    pub root_conv: String,
    pub run_id: String,
}

const SEED_SQL: &str = "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('user-1','u@example.com',1,1); INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at) VALUES('repo-1','user-1','vox','local','/tmp/vox','main',1,1); INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path) VALUES('thread-1','repo-1','user-1','Swarm',1,1,1,'main','/tmp/vox'); INSERT INTO conversations(id,thread_id,user_id,title,harness_id,title_source,created_at,updated_at,swarm_enabled) VALUES('conv-root','thread-1','user-1','Swarm','codex','generated',1,1,1);";

pub(super) fn setup() -> Harness {
    let store = Arc::new(Store::open_in_memory().unwrap());
    store
        .lock_connection()
        .unwrap()
        .execute_batch(SEED_SQL)
        .unwrap();
    let ctrl_req = ControlRunRequest {
        user_id: "user-1",
        thread_id: "thread-1",
        conversation_id: "conv-root",
        objective: "Swarm",
        now_ms: NOW,
    };
    let ctrl = store.ensure_control_run(ctrl_req).unwrap();
    let (sources, noop) = (
        Arc::new(FakeSources::default()),
        Arc::new(NoopPorts::default()),
    );
    let ports = Ports {
        sources: sources.clone(),
        runtime: noop.clone(),
        worktrees: noop.clone(),
    };
    let service = OrchestrationService::new(store.clone(), ports);
    let managed = Arc::new(FakeManaged::default());
    *managed.store.lock().unwrap() = Some(store.clone());
    let terminal = Arc::new(FakeTerminal::default());
    let executors = SwarmExecutors::new(managed.clone(), terminal.clone());
    let engine = OrchestrationEngine::new(store.clone(), service.clone(), executors, None);
    Harness {
        store,
        service,
        engine,
        managed,
        terminal,
        sources,
        runtime: noop,
        root_conv: "conv-root".into(),
        run_id: ctrl.run_id,
    }
}

pub(super) fn item(name: &str, task: &str) -> DelegateItem {
    DelegateItem {
        name: Some(name.into()),
        role: Some("reviewer".into()),
        spec: None,
        task: task.into(),
        title: None,
        agent: None,
        isolation: SwarmIsolation::Shared,
        base_commit_sha: None,
        depends_on: vec![],
        key: None,
    }
}

/// A worker pinned to one agent, so an outage fails it instead of moving it to a fallback.
pub(super) fn pinned(name: &str, task: &str) -> DelegateItem {
    DelegateItem {
        agent: Some("codex".into()),
        ..item(name, task)
    }
}

pub(super) fn result_msg(key: &str, text: &str) -> Outgoing {
    Outgoing {
        to: "parent".into(),
        kind: MessageKind::Result,
        text: text.into(),
        re: None,
        interrupt: false,
        artifacts: vec![],
        outcome: Some(Outcome::Ok),
        metrics: None,
        key: key.into(),
    }
}

#[test]
fn admit_launch_bind_runs_single_agent_and_swarm_with_fake_executor() {
    let h = setup();
    let req = DelegateRequest {
        items: vec![item("one", "auth"), item("two", "db")],
        window: Some(2),
    };
    h.service.delegate(&h.root_conv, &req, NOW).unwrap();
    let summary = h.engine.tick(NOW + 1).unwrap();
    assert_eq!((summary.launched, summary.bound), (2, 2));
}
