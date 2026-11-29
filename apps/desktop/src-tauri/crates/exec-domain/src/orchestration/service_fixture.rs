//! Fake settings, roles, and agent readiness for the service tests.

use std::sync::{Arc, Mutex};

use super::builtins::built_in_roles;
use super::refusal::ServiceRefusal;
use super::role_resolver::{AgentView, EligibilityView, RoleDirectory};
use super::service::{
    AgentRuntime, DelegationSettings, DelegationSources, Ports, PromoteFiles, SwarmWorktrees,
};
use crate::store::orchestration::{Audience, InterfaceMode};
use crate::store::Store;

pub(crate) const DEFAULTS: DelegationSettings = DelegationSettings {
    delegation_enabled: true,
    rsi_swarm_enabled: true,
    machine_running_ceiling: 16,
};

/// Two ready managed agents and one terminal agent, with the built-in roles.
pub(crate) struct FakeSources {
    settings: Mutex<DelegationSettings>,
}

impl FakeSources {
    pub(crate) fn new() -> Arc<Self> {
        Arc::new(Self {
            settings: Mutex::new(DEFAULTS),
        })
    }

    pub(crate) fn set(&self, change: impl FnOnce(&mut DelegationSettings)) {
        change(&mut self.settings.lock().unwrap());
    }
}

impl DelegationSources for FakeSources {
    fn settings(&self, _: &Audience) -> Result<DelegationSettings, ServiceRefusal> {
        Ok(*self.settings.lock().unwrap())
    }

    fn directory(&self, _: &Audience) -> Result<RoleDirectory, ServiceRefusal> {
        Ok(RoleDirectory {
            builtin: built_in_roles(),
            ..RoleDirectory::default()
        })
    }

    fn eligibility(&self, _: &Audience) -> Result<EligibilityView, ServiceRefusal> {
        let agent = |id: &str, mode, has_tools| AgentView {
            id: id.into(),
            mode,
            has_tools,
            not_ready: None,
            models: vec![],
        };
        Ok(EligibilityView {
            agents: vec![
                agent("antigravity_cli", InterfaceMode::Managed, true),
                agent("opencode", InterfaceMode::Managed, true),
                agent("codex", InterfaceMode::Managed, true),
                agent("droid", InterfaceMode::Terminal, false),
            ],
        })
    }
}

/// Stands in for the daemon's stop sweeper: ends every accepted stop the way it does.
pub(crate) struct FakeRuntime {
    store: Arc<Store>,
    pub(crate) sweeps: Mutex<u32>,
    /// Leave targets running, as a process that cannot be confirmed gone.
    pub(crate) stuck: Mutex<bool>,
}

impl FakeRuntime {
    pub(crate) fn pump(&self) {
        if *self.stuck.lock().unwrap() {
            return;
        }
        for operation in self.store.pending_stop_operations().unwrap() {
            for target in &operation.targets {
                self.store
                    .settle_worker_attempt(
                        &target.worker_id,
                        target.generation,
                        "stopped",
                        Some("user_stopped"),
                        super::support::now_ms(),
                    )
                    .unwrap();
            }
            self.store
                .complete_stop_operation(&operation.operation_id, super::support::now_ms())
                .unwrap();
        }
    }
}

impl AgentRuntime for FakeRuntime {
    fn sweep_stops(&self) {
        *self.sweeps.lock().unwrap() += 1;
        self.pump();
    }

    fn settle_stops(&self) {
        self.pump();
    }
}

/// Records what the service asks of the files, and can be made to fail.
#[derive(Default)]
pub(crate) struct FakeWorktrees {
    pub(crate) snapshots: Mutex<Vec<String>>,
    pub(crate) promoted: Mutex<Vec<String>>,
    pub(crate) pruned: Mutex<Vec<String>>,
    pub(crate) fail_promote: Mutex<Option<ServiceRefusal>>,
    pub(crate) fail_prune: Mutex<bool>,
}

impl SwarmWorktrees for FakeWorktrees {
    fn snapshot(&self, worker_path: &str, _: &str) -> Result<String, ServiceRefusal> {
        self.snapshots.lock().unwrap().push(worker_path.to_string());
        Ok("c".repeat(40))
    }

    fn promote(&self, files: &PromoteFiles<'_>) -> Result<u32, ServiceRefusal> {
        if let Some(refusal) = self.fail_promote.lock().unwrap().clone() {
            return Err(refusal);
        }
        self.promoted
            .lock()
            .unwrap()
            .push(files.winner_worktree.to_string());
        Ok(3)
    }

    fn prune(&self, _: &str, worktree: &str) -> Result<(), ServiceRefusal> {
        if *self.fail_prune.lock().unwrap() {
            return Err(ServiceRefusal::new("transient"));
        }
        self.pruned.lock().unwrap().push(worktree.to_string());
        Ok(())
    }
}

/// The three ports over one store, and the fakes behind them for the test to steer and read.
pub(crate) struct Fakes {
    pub(crate) sources: Arc<FakeSources>,
    pub(crate) runtime: Arc<FakeRuntime>,
    pub(crate) worktrees: Arc<FakeWorktrees>,
}

pub(crate) fn ports(store: &Arc<Store>) -> (Ports, Fakes) {
    let fakes = Fakes {
        sources: FakeSources::new(),
        runtime: Arc::new(FakeRuntime {
            store: store.clone(),
            sweeps: Mutex::new(0),
            stuck: Mutex::new(false),
        }),
        worktrees: Arc::new(FakeWorktrees::default()),
    };
    let ports = Ports {
        sources: fakes.sources.clone(),
        runtime: fakes.runtime.clone(),
        worktrees: fakes.worktrees.clone(),
    };
    (ports, fakes)
}
