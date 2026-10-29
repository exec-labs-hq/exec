//! `orchestration_lease promote`: bring the winning isolated worktree back to the chat.

use super::finalize::Finalized;
use super::ports::PromoteFiles;
use super::OrchestrationService;
use crate::orchestration::refusal::ServiceRefusal;
use crate::store::orchestration::PromotionPlan;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Promoted {
    pub worktree_key: String,
    pub winner_path: String,
    pub result_commit_sha: String,
    pub files_applied: u32,
    pub worktrees_pruned: u32,
}

impl OrchestrationService {
    /// Promote the isolated worker at `winner_path` into the chat's worktree.
    ///
    /// Everything in the cohort that still runs is stopped first, so nothing writes
    /// while files are copied. If the files do not apply, nothing changes and the
    /// winner's worktree is kept, so the call can be repeated.
    pub fn promote(
        &self,
        conversation_id: &str,
        winner_path: &str,
        now_ms: i64,
    ) -> Result<Promoted, ServiceRefusal> {
        self.ports.runtime.settle_workers();
        let mut plan =
            self.store
                .orchestration_begin_promotion(conversation_id, winner_path, now_ms)?;
        let woken: Vec<&str> = plan.stopping.iter().map(|t| t.worker_id.as_str()).collect();
        self.notifier.notify(&woken);
        if !plan.stopping.is_empty() {
            self.ports.runtime.settle_stops();
            self.record_stopped_winner_snapshot(&mut plan)?;
            if self.store.orchestration_any_live(&plan.stopping)? {
                self.store.orchestration_abort_promotion(&plan, now_ms)?;
                return Err(ServiceRefusal::new("quiescence_unconfirmed"));
            }
        }
        let (result_commit_sha, files_applied) = match self.apply_promotion(&plan) {
            Ok(applied) => applied,
            Err(refusal) => {
                self.store.orchestration_abort_promotion(&plan, now_ms)?;
                return Err(refusal);
            }
        };
        let targets =
            self.store
                .orchestration_complete_promotion(&plan, &result_commit_sha, now_ms)?;
        let mut pruning = Finalized::default();
        let gone = self.prune(&plan.parent_worktree, &targets, &mut pruning);
        self.store.orchestration_record_pruned(&gone, now_ms)?;
        self.dispatch(&plan.run_id, now_ms)?;
        self.ports.runtime.wake_engine();
        Ok(Promoted {
            worktree_key: plan.worktree_key.clone(),
            winner_path: plan.winner.path.clone(),
            result_commit_sha,
            files_applied,
            worktrees_pruned: pruning.pruned,
        })
    }

    /// Record the winner's end state if it has none, then apply its changes.
    fn apply_promotion(&self, plan: &PromotionPlan) -> Result<(String, u32), ServiceRefusal> {
        let winner = &plan.winner;
        let worktree = winner
            .worktree_path
            .as_deref()
            .ok_or_else(|| ServiceRefusal::new("invalid_winner_path"))?;
        let seed = winner
            .seed_commit_sha
            .as_deref()
            .ok_or_else(|| ServiceRefusal::new("invalid_winner_path"))?;
        let result = match &winner.result_commit_sha {
            Some(sha) => sha.clone(),
            None => {
                let sha = self.ports.worktrees.snapshot(&winner.path, worktree)?;
                self.store
                    .orchestration_record_result_commit(&winner.worker_id, &sha)?;
                sha
            }
        };
        let files = self.ports.worktrees.promote(&PromoteFiles {
            parent_worktree: &plan.parent_worktree,
            winner_worktree: worktree,
            seed_commit_sha: seed,
            result_commit_sha: &result,
        })?;
        Ok((result, files))
    }

    /// Once a running winner has settled, record its snapshot right away so its
    /// worktree stays eligible for retry even if a sibling is slow to settle.
    fn record_stopped_winner_snapshot(
        &self,
        plan: &mut PromotionPlan,
    ) -> Result<(), ServiceRefusal> {
        if plan.winner.result_commit_sha.is_some() {
            return Ok(());
        }
        let winner_stop: Vec<_> = plan
            .stopping
            .iter()
            .filter(|t| t.worker_id == plan.winner.worker_id)
            .cloned()
            .collect();
        if self.store.orchestration_any_live(&winner_stop)? {
            return Ok(());
        }
        let Some(worktree) = plan.winner.worktree_path.as_deref() else {
            return Ok(());
        };
        let sha = self.ports.worktrees.snapshot(&plan.winner.path, worktree)?;
        self.store
            .orchestration_record_result_commit(&plan.winner.worker_id, &sha)?;
        plan.winner.result_commit_sha = Some(sha);
        Ok(())
    }
}
