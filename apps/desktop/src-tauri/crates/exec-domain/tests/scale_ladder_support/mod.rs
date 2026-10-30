//! The fakes and ledger fixture the scale ladder runs on.

use std::sync::Arc;

use exec_domain::orchestration::builtins::built_in_roles;
use exec_domain::orchestration::delegate_item::DelegateItem;
use exec_domain::orchestration::delegation_policy::MAX_ACTIVE_WORKERS_IN_RUN;
use exec_domain::orchestration::refusal::ServiceRefusal;
use exec_domain::orchestration::role_resolver::{EligibilityView, RoleDirectory};
use exec_domain::orchestration::service::{
    AgentRuntime, DelegateRequest, DelegationSettings, DelegationSources, Ending,
    OrchestrationService, Ports, PromoteFiles, SwarmWorktrees,
};
use exec_domain::orchestration::types::SwarmIsolation;
use exec_domain::store::orchestration::{Audience, ControlRunRequest, InterfaceMode};
use exec_domain::store::Store;

pub const NOW: i64 = 1_760_000_000_000;
pub const BATCH: usize = 64;

pub struct Sources;
impl DelegationSources for Sources {
    fn settings(&self, _: &Audience) -> Result<DelegationSettings, ServiceRefusal> {
        Ok(DelegationSettings {
            delegation_enabled: true,
            rsi_swarm_enabled: true,
            machine_running_ceiling: MAX_ACTIVE_WORKERS_IN_RUN,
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
            // The ladder delegates read-only roles, which only an agent that can enforce read-only runs.
            agents: ["opencode", "codex"]
                .map(|id| exec_domain::orchestration::role_resolver::AgentView {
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

pub struct Machine;
impl AgentRuntime for Machine {
    fn sweep_stops(&self) {}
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

pub struct Ladder {
    pub store: Arc<Store>,
    pub service: OrchestrationService,
    pub run_id: String,
    pub clock: i64,
    pub _dir: tempfile::TempDir,
}

pub fn ladder() -> Ladder {
    let dir = tempfile::tempdir().unwrap();
    let store = Arc::new(Store::open(&dir.path().join("exec.db")).unwrap());
    store
        .lock_connection()
        .unwrap()
        .execute_batch(
            "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('user-1','u@example.com',1,1);
             INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at) VALUES('repo-1','user-1','vox','local','/tmp/vox','main',1,1);
             INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path) VALUES('thread-1','repo-1','user-1','Swarm',1,1,1,'main','/tmp/vox');
             INSERT INTO conversations(id,thread_id,user_id,title,harness_id,title_source,created_at,updated_at,swarm_enabled) VALUES('conv-root','thread-1','user-1','Swarm','codex','generated',1,1,1);",
        )
        .unwrap();
    let control = store
        .ensure_control_run(ControlRunRequest {
            user_id: "user-1",
            thread_id: "thread-1",
            conversation_id: "conv-root",
            objective: "Scale",
            now_ms: NOW,
        })
        .unwrap();
    let machine = Arc::new(Machine);
    let ports = Ports {
        sources: Arc::new(Sources),
        runtime: machine.clone(),
        worktrees: machine,
    };
    let service = OrchestrationService::new(store.clone(), ports);
    Ladder {
        store,
        service,
        run_id: control.run_id,
        clock: NOW,
        _dir: dir,
    }
}

pub fn items(from: usize, count: usize) -> Vec<DelegateItem> {
    (from..from + count)
        .map(|n| DelegateItem {
            name: Some(format!("w{n:04}")),
            role: Some("reviewer".into()),
            spec: None,
            task: format!("Review slice {n}."),
            title: None,
            agent: None,
            isolation: SwarmIsolation::Shared,
            base_commit_sha: None,
            depends_on: vec![],
            key: None,
        })
        .collect()
}

impl Ladder {
    pub fn tick(&mut self) -> i64 {
        self.clock += 1;
        self.clock
    }

    pub fn delegate(
        &mut self,
        from: usize,
        count: usize,
        window: Option<u32>,
    ) -> Result<(i64, i64, i64), ServiceRefusal> {
        let now = self.tick();
        let reply = self.service.delegate(
            "conv-root",
            &DelegateRequest {
                items: items(from, count),
                window,
            },
            now,
        )?;
        Ok((
            reply.totals.running,
            reply.totals.queued,
            reply.totals.run_budget_left,
        ))
    }

    pub fn live(&self) -> Vec<(String, i64)> {
        let connection = self.store.lock_connection().unwrap();
        let mut statement = connection.prepare("SELECT id, current_generation FROM orchestration_workers WHERE state IN ('starting','active') AND parent_worker_id IS NOT NULL").unwrap();
        statement
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap()
            .map(Result::unwrap)
            .collect()
    }

    pub fn count(&self, table: &str) -> i64 {
        self.store
            .lock_connection()
            .unwrap()
            .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get(0))
            .unwrap()
    }

    /// End every live worker, so the dispatcher starts the next ones. Returns how many ended.
    pub fn drain_step(&mut self, bound: usize) -> usize {
        let live = self.live();
        assert!(
            live.len() <= bound,
            "{} running beyond the bound of {bound}",
            live.len()
        );
        for (id, generation) in &live {
            let now = self.tick();
            self.service
                .finalize(id, *generation, Ending::Stopped("scale_ladder"), now)
                .unwrap();
        }
        live.len()
    }

    pub fn drain(&mut self, bound: usize) -> usize {
        let mut ended = 0;
        loop {
            let step = self.drain_step(bound);
            if step == 0 {
                return ended;
            }
            ended += step;
        }
    }
}
