//! The Swarm Orchestration Engine (`O3.1`, `O3.2`, `O3.2b`, `O3.3`, `OR.1`, `OR.4`, `OR.5`, `OR.6`).
//!
//! Drives the durable SQLite swarm ledger through six deterministic, idempotent
//! passes (`admit` -> `launch` -> `bind` -> `settle` -> `close`, plus startup/tick
//! `reconcile`). Every pass reads and mutates state exclusively through the
//! ledger transactions (`T1`..`T6`), so a crash between any two passes recovers
//! cleanly on the next tick without duplicate sessions or leaked capabilities.

pub mod admit;
pub mod bind;
pub mod close;
pub mod delivery_pump;
mod delivery_render;
pub mod executor_harness;
pub mod executor_managed;
pub mod executor_select;
pub mod executor_terminal;
pub mod launch;
mod outage_breaker;
pub mod reconcile;
pub mod settle;
mod task_archive;
mod turn_completion;
pub mod worker_issuer;

#[cfg(test)]
mod change_notice_tests;
#[cfg(test)]
mod close_tests;
#[cfg(test)]
mod delivery_pump_tests;
#[cfg(test)]
mod e2e_client;
#[cfg(test)]
mod e2e_fault_recovery_tests;
#[cfg(test)]
mod e2e_fixture;
#[cfg(test)]
mod e2e_repo;
#[cfg(test)]
mod e2e_report_tests;
#[cfg(test)]
mod e2e_rsi_concurrent_tick_tests;
#[cfg(test)]
mod e2e_rsi_worktree_tests;
#[cfg(test)]
mod e2e_scheduled_loop_swarm_tests;
#[cfg(test)]
mod e2e_shared_swarm_tests;
#[cfg(test)]
mod executor_tests;
#[cfg(test)]
mod fake_terminal;
#[cfg(test)]
mod real_agent_tests;
#[cfg(test)]
mod terminal_executor_tests;
#[cfg(test)]
mod terminal_exit_summary_tests;
#[cfg(test)]
mod terminal_mutation_tests;
#[cfg(test)]
mod terminal_test_support;
#[cfg(test)]
mod tests;
#[cfg(test)]
mod turn_completion_tests;

use std::path::PathBuf;
use std::sync::Arc;

use exec_domain::orchestration::service::OrchestrationService;
use exec_domain::orchestration::terminal::Activity;
use exec_domain::pty::PtyManager;
use exec_domain::store::orchestration::Reconciled;
use exec_domain::store::Store;

use executor_harness::HarnessManagedExecutor;
use executor_managed::{StoreManagedExecutor, TurnEndOutcome};
use executor_select::SwarmExecutors;
use executor_terminal::PtyTerminalExecutor;

/// Summary of work performed during one `OrchestrationEngine::tick`.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct TickSummary {
    pub admitted_runs: u32,
    pub launched: u32,
    pub bound: u32,
    pub settled: u32,
    pub closed: u32,
}

/// The daemon-owned swarm execution engine.
pub struct OrchestrationEngine {
    store: Arc<Store>,
    service: OrchestrationService,
    executors: SwarmExecutors,
    worktrees_root: Option<PathBuf>,
}

/// One tick at a time for the whole daemon. The background sweeper and the MCP runtime each
/// build their own engine over the same store, so a per-engine lock would let two ticks launch
/// the same worker and collide on its worktree.
static TICK_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

impl OrchestrationEngine {
    pub fn new(
        store: Arc<Store>,
        service: OrchestrationService,
        executors: SwarmExecutors,
        worktrees_root: Option<PathBuf>,
    ) -> Arc<Self> {
        Arc::new(Self {
            store,
            service,
            executors,
            worktrees_root,
        })
    }

    pub fn from_services(services: &crate::services::Services) -> Arc<Self> {
        let managed = HarnessManagedExecutor::new(
            services.store.clone(),
            services.harness.clone(),
            services.tasks.clone(),
            services.runtime.clone(),
        );
        let terminal = PtyTerminalExecutor::from_services(services);
        Self::new(
            services.store.clone(),
            services.swarm.clone(),
            SwarmExecutors::new(managed, terminal),
            Some(services.visible_roots.worktrees.clone()),
        )
    }

    pub fn with_default_executors(
        store: Arc<Store>,
        service: OrchestrationService,
        ptys: Arc<PtyManager>,
        context: Arc<exec_domain::execution_context::AppContext>,
        terminal_agents: Arc<exec_domain::terminal_agents::TerminalAgentService>,
        worktrees_root: Option<PathBuf>,
    ) -> Arc<Self> {
        let managed = StoreManagedExecutor::new(store.clone());
        let terminal = PtyTerminalExecutor::new(
            ptys,
            context,
            store.clone(),
            terminal_agents,
            service.clone(),
        );
        Self::new(
            store,
            service,
            SwarmExecutors::new(managed, terminal),
            worktrees_root,
        )
    }

    pub fn store(&self) -> &Arc<Store> {
        &self.store
    }

    pub fn service(&self) -> &OrchestrationService {
        &self.service
    }

    pub fn executors(&self) -> &SwarmExecutors {
        &self.executors
    }

    /// Run one full deterministic pass sequence (`admit` -> `launch` -> `bind` ->
    /// `delivery_pump` -> `settle` -> `close`), draining any dependents unblocked by `settle` or `close`.
    pub fn tick(&self, now_ms: i64) -> Result<TickSummary, String> {
        let _guard = TICK_LOCK.lock().unwrap_or_else(|p| p.into_inner());
        let mut summary = TickSummary {
            admitted_runs: self.admit_pass(now_ms)?,
            launched: self.launch_pass(now_ms)?,
            bound: self.bind_pass(now_ms)?,
            settled: {
                let _ = self.delivery_pump_pass(now_ms)?;
                self.settle_pass(now_ms)?
            },
            closed: self.close_pass(now_ms)?,
        };
        if summary.settled > 0 || summary.closed > 0 {
            summary.admitted_runs = summary
                .admitted_runs
                .saturating_add(self.admit_pass(now_ms)?);
            summary.launched = summary.launched.saturating_add(self.launch_pass(now_ms)?);
            summary.bound = summary.bound.saturating_add(self.bind_pass(now_ms)?);
            let _ = self.delivery_pump_pass(now_ms)?;
        }
        self.store.settle_closed_external_runs(now_ms)?;
        Ok(summary)
    }

    pub fn delivery_pump_pass(&self, now_ms: i64) -> Result<u32, String> {
        delivery_pump::pass(&self.store, &self.executors, now_ms)
    }

    pub fn admit_pass(&self, now_ms: i64) -> Result<u32, String> {
        admit::pass(&self.store, &self.service, now_ms)
    }

    pub fn launch_pass(&self, now_ms: i64) -> Result<u32, String> {
        launch::pass(
            &self.store,
            &self.service,
            &self.executors,
            self.worktrees_root.as_deref(),
            now_ms,
        )
    }

    pub fn bind_pass(&self, now_ms: i64) -> Result<u32, String> {
        bind::pass(&self.store, &self.service, &self.executors, now_ms)
    }

    pub fn settle_pass(&self, now_ms: i64) -> Result<u32, String> {
        settle::pass(&self.store, &self.service, &self.executors, now_ms)
    }

    pub fn close_pass(&self, now_ms: i64) -> Result<u32, String> {
        close::pass(&self.store, &self.service, &self.executors, now_ms)
    }

    pub fn reconcile_pass(&self, now_ms: i64) -> Result<Reconciled, String> {
        reconcile::pass(&self.store, &self.service, now_ms)
    }

    pub fn on_managed_turn_ended(
        &self,
        worker_id: &str,
        generation: i64,
        interrupted: bool,
        last_assistant_text: Option<&str>,
        now_ms: i64,
    ) -> Result<TurnEndOutcome, String> {
        settle::on_managed_turn_ended(
            &self.store,
            &self.service,
            &self.executors,
            worker_id,
            generation,
            interrupted,
            last_assistant_text,
            now_ms,
        )
    }

    pub fn on_terminal_output(
        &self,
        worker_id: &str,
        generation: i64,
        harness_id: &str,
        screen: &str,
        now_ms: i64,
    ) -> Result<Option<Activity>, String> {
        executor_terminal::on_terminal_output(
            &self.store,
            &self.service,
            worker_id,
            generation,
            harness_id,
            screen,
            now_ms,
        )
    }

    pub fn on_terminal_exit(
        &self,
        worker_id: &str,
        generation: i64,
        exit_code: Option<i32>,
        screen_tail: &str,
        now_ms: i64,
    ) -> Result<(), String> {
        executor_terminal::on_terminal_exit(
            &self.store,
            &self.service,
            worker_id,
            generation,
            exit_code,
            screen_tail,
            now_ms,
        )
    }
}

#[cfg(test)]
mod harness_stop_tests;
