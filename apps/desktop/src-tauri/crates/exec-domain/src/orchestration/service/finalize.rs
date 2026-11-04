//! A worker ends (T3b), the dispatcher reacts, and an isolated worktree that is
//! no longer wanted is removed.

use super::OrchestrationService;
use crate::orchestration::refusal::ServiceRefusal;
use crate::store::orchestration::{PruneTarget, WorkerContext};

#[path = "initial_prompt_failure.rs"]
mod initial_prompt_failure;

/// How a worker ends.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Ending {
    /// As its own result said: `ok` succeeds, anything else fails.
    Reported,
    Failed(&'static str),
    Stopped(&'static str),
    /// Process quiescence could not be confirmed; the write lease must remain held.
    QuiescenceUnconfirmed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Finalized {
    /// False when the worker had already ended, which is not an error: ending happens once.
    pub ended: bool,
    /// Isolated worktrees removed because of this ending.
    pub pruned: u32,
    /// Worktrees that could not be removed now. They stay recorded and are retried.
    pub prune_failed: u32,
}

impl OrchestrationService {
    /// End one attempt, retaining its write fence when process quiescence is unknown.
    ///
    /// Starts whatever its ending frees, wakes its parent, and removes its isolated
    /// worktree unless the worker succeeded, whose worktree waits for a promotion.
    pub fn finalize(
        &self,
        worker_id: &str,
        generation: i64,
        ending: Ending,
        now_ms: i64,
    ) -> Result<Finalized, ServiceRefusal> {
        let context = self
            .store
            .orchestration_worker_context(worker_id)?
            .ok_or_else(|| ServiceRefusal::new("not_found"))?;
        let (state, code) = match ending {
            Ending::Reported => self
                .store
                .orchestration_reported_ending(worker_id)?
                .ok_or_else(|| ServiceRefusal::new("no_result"))?,
            Ending::Failed(code) => ("failed", Some(code)),
            Ending::Stopped(code) => ("stopped", Some(code)),
            Ending::QuiescenceUnconfirmed => ("failed", Some("quiescence_unconfirmed")),
        };
        let ended = if matches!(ending, Ending::QuiescenceUnconfirmed) {
            self.store
                .fail_unquiesced_worker_attempt(worker_id, generation, now_ms)?
        } else {
            self.store
                .settle_worker_attempt(worker_id, generation, state, code, now_ms)?
        };
        self.finish_finalization(worker_id, context, ended, now_ms)
    }

    fn finish_finalization(
        &self,
        worker_id: &str,
        context: WorkerContext,
        ended: bool,
        now_ms: i64,
    ) -> Result<Finalized, ServiceRefusal> {
        let mut done = Finalized {
            ended,
            ..Finalized::default()
        };
        self.dispatch(&context.run_id, now_ms)?;
        self.prune_unwanted(&context.run_id, now_ms, &mut done)?;
        let mut woken = vec![worker_id];
        woken.extend(context.parent_worker_id.as_deref());
        self.notifier.notify(&woken);
        if ended {
            self.announce_change(&context.run_id);
        }
        Ok(done)
    }

    /// Tell the Console a worker of `run_id` started or ended, so it redraws the swarm.
    pub fn announce_change(&self, run_id: &str) {
        self.ports.runtime.notify_changed(run_id);
    }

    /// Run one dispatcher pass over `run_id`: start what may start now.
    ///
    /// Safe to repeat. Every ending runs it, and so does the reconciler, so a start
    /// that one missed is made by the next.
    pub fn dispatch(&self, run_id: &str, now_ms: i64) -> Result<(), ServiceRefusal> {
        let audience = self.store.orchestration_run_audience(run_id)?;
        let settings = self.ports.sources.settings(&audience)?;
        self.store.orchestration_dispatch(
            run_id,
            &self.dispatch_policy(&audience, &settings),
            now_ms,
        )?;
        Ok(())
    }

    /// Remove the isolated worktrees of every worker that failed or was stopped, which a
    /// crash or a failed removal left behind. Returns how many were removed.
    pub fn reap_worktrees(&self, now_ms: i64) -> Result<u32, ServiceRefusal> {
        let mut done = Finalized::default();
        for run_id in self.store.orchestration_runs_to_reap()? {
            self.prune_unwanted(&run_id, now_ms, &mut done)?;
        }
        Ok(done.pruned)
    }

    /// Remove every isolated worktree of `run_id` that failed or was stopped, then record it.
    fn prune_unwanted(
        &self,
        run_id: &str,
        now_ms: i64,
        done: &mut Finalized,
    ) -> Result<(), ServiceRefusal> {
        let targets = self.store.orchestration_prunable_worktrees(run_id)?;
        if targets.is_empty() {
            return Ok(());
        }
        let parent = self.store.orchestration_parent_worktree(run_id)?;
        let gone = self.prune(&parent, &targets, done);
        self.store.orchestration_record_pruned(&gone, now_ms)?;
        Ok(())
    }

    /// Remove each worktree. Returns the workers whose worktree is gone.
    pub(super) fn prune(
        &self,
        parent_worktree: &str,
        targets: &[PruneTarget],
        done: &mut Finalized,
    ) -> Vec<String> {
        let mut gone = Vec::new();
        for target in targets {
            let removed = match &target.path {
                Some(path) => self.ports.worktrees.prune(parent_worktree, path).is_ok(),
                // It was never made, so there is nothing on disk.
                None => true,
            };
            if removed {
                done.pruned += 1;
                gone.push(target.worker_id.clone());
            } else {
                done.prune_failed += 1;
            }
        }
        gone
    }
}
