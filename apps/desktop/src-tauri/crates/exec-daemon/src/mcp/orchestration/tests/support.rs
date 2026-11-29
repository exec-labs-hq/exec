//! A real ledger with `/root` and its child `/root/a`, each bound to a conversation,
//! behind the real provider, with settings and agents that never touch the network.

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use exec_domain::orchestration::builtins::built_in_roles;
use exec_domain::orchestration::refusal::ServiceRefusal;
use exec_domain::orchestration::role_resolver::{AgentView, EligibilityView, RoleDirectory};
use exec_domain::orchestration::service::{
    AgentRuntime, DelegationSettings, DelegationSources, OrchestrationService, Ports, PromoteFiles,
    SwarmWorktrees,
};
use exec_domain::store::orchestration::{Audience, ControlRunRequest, InterfaceMode};
use exec_domain::store::Store;
use exec_domain::SystemClock;
use exec_mcp_hub::{ConversationScope, OrchestrationAccess, Principal, Provider, ToolCall};
use exec_mcp_protocol::tool::ToolError;
use serde_json::Value;

use super::super::OrchestrationProvider;

pub(super) struct Sources;

impl DelegationSources for Sources {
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
            ..RoleDirectory::default()
        })
    }

    fn eligibility(&self, _: &Audience) -> Result<EligibilityView, ServiceRefusal> {
        Ok(EligibilityView {
            agents: ["antigravity_cli", "opencode", "codex"]
                .map(|id| AgentView {
                    id: id.into(),
                    mode: InterfaceMode::Managed,
                    has_tools: true,
                    not_ready: None,
                    models: vec![],
                })
                .to_vec(),
        })
    }
}

/// Counts what the service asks of the machine, and does none of it.
#[derive(Default)]
pub(super) struct Machine {
    pub(super) sweeps: Mutex<u32>,
}

impl AgentRuntime for Machine {
    fn sweep_stops(&self) {
        *self.sweeps.lock().unwrap() += 1;
    }

    fn settle_stops(&self) {}
}

impl SwarmWorktrees for Machine {
    fn snapshot(&self, _: &str, _: &str) -> Result<String, ServiceRefusal> {
        Ok("c".repeat(40))
    }

    fn promote(&self, _: &PromoteFiles<'_>) -> Result<u32, ServiceRefusal> {
        Ok(0)
    }

    fn prune(&self, _: &str, _: &str) -> Result<(), ServiceRefusal> {
        Ok(())
    }
}

pub(super) struct Fixture {
    pub(super) provider: Arc<OrchestrationProvider>,
    pub(super) store: Arc<Store>,
    pub(super) machine: Arc<Machine>,
}

pub(super) fn fixture() -> Fixture {
    let store = Arc::new(Store::open_in_memory().unwrap());
    store
        .lock_connection()
        .unwrap()
        .execute_batch(
            "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('user-1','a@example.test',1,1);
             INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
               VALUES('repo-1','user-1','Exec','local','/tmp/exec','main',1,1);
             INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path)
               VALUES('thread-1','repo-1','user-1','One',1,1,1,'main','/tmp/exec-1');
             INSERT INTO conversations(id,thread_id,user_id,title,harness_id,title_source,created_at,updated_at,swarm_enabled)
               VALUES('conv-root','thread-1','user-1','Root','codex','generated',1,1,1);
             INSERT INTO conversations(id,thread_id,user_id,title,harness_id,title_source,created_at,updated_at)
               VALUES('conv-a','thread-1','user-1','A','codex','generated',1,1);",
        )
        .unwrap();
    let control = store
        .ensure_control_run(ControlRunRequest {
            user_id: "user-1",
            thread_id: "thread-1",
            conversation_id: "conv-root",
            objective: "Coordinate.",
            now_ms: 1,
        })
        .unwrap();
    let connection = store.lock_connection().unwrap();
    connection
        .execute(
            &format!(
                "INSERT INTO orchestration_workers(
                   id,run_id,role_id,role_name,planner,mutation_capability,title,task,state,
                   current_generation,created_at_ms,updated_at_ms,parent_worker_id,role,name,path
                 ) VALUES('worker-a','{}','builtin_investigator','Investigator',0,'read_only','A','Look.',
                          'active',1,1,1,'{}','worker','a','/root/a')",
                control.run_id, control.worker_id
            ),
            [],
        )
        .unwrap();
    connection
        .execute(
            "INSERT INTO orchestration_worker_attempts(
               worker_id,generation,candidate_position,interface_mode,harness_id,
               child_conversation_id,state,may_have_mutated,started_at_ms)
             VALUES('worker-a',1,0,'managed','codex','conv-a','running',0,1)",
            [],
        )
        .unwrap();
    drop(connection);
    let machine = Arc::new(Machine::default());
    let service = OrchestrationService::new(
        store.clone(),
        Ports {
            sources: Arc::new(Sources),
            runtime: machine.clone(),
            worktrees: machine.clone(),
        },
    );
    Fixture {
        provider: OrchestrationProvider::new(service, Arc::new(SystemClock)),
        store,
        machine,
    }
}

pub(super) fn scope(conversation: &str, access: OrchestrationAccess) -> ConversationScope {
    ConversationScope {
        user_id: "user-1".into(),
        thread_id: "thread-1".into(),
        conversation_id: conversation.into(),
        run_id: None,
        orchestration: access,
        capability_id: "cap".into(),
    }
}

impl Fixture {
    pub(super) fn call(
        &self,
        conversation: &str,
        call_id: &str,
        tool: &str,
        arguments: Value,
    ) -> Result<Value, ToolError> {
        self.provider
            .call(ToolCall {
                call_id: call_id.into(),
                session: "session".into(),
                tool: tool.into(),
                principal: Principal::Conversation(scope(
                    conversation,
                    OrchestrationAccess::Delegate,
                )),
                arguments,
                deadline: Instant::now() + Duration::from_secs(60),
            })
            .map(|output| output.value)
    }

    /// The root calling.
    pub(super) fn root(&self, tool: &str, arguments: Value) -> Result<Value, ToolError> {
        self.call("conv-root", "call", tool, arguments)
    }
}

/// The stable `details.code` of a refused call.
pub(super) fn code_of(error: &ToolError) -> String {
    error.details.as_ref().unwrap()["code"]
        .as_str()
        .unwrap()
        .to_string()
}
