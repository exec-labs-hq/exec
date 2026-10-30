//! Reconcile pass (`O3.1`, `O3.3`): recovers orphaned `admitting`/`running`
//! attempts (`T6`) and reaps stale `.rsi/` child worktrees (`OR.16`).
//!
//! When an attempt is lost before mutating (`may_have_mutated == 0`) and has used
//! fewer than 2 automatic retries (`retries_used < 2`), `store.orchestration_reconcile`
//! creates attempt `generation + 1` in `admitting` and increments `retries_used`.
//! Once `retries_used == 2` (after two automatic retries), the next loss settles
//! the worker as `failed` (`session_lost_on_restart`) and wakes its parent
//! (`lost_attempt_gets_generation_plus_one_then_fails_after_two_retries`).

use exec_domain::orchestration::service::OrchestrationService;
use exec_domain::store::orchestration::Reconciled;
use exec_domain::store::Store;

/// Reconcile orphaned attempts (`T6`) and reap prunable `.rsi/` child worktrees.
pub fn pass(
    store: &Store,
    service: &OrchestrationService,
    now_ms: i64,
) -> Result<Reconciled, String> {
    let reconciled = store.orchestration_reconcile(now_ms)?;
    let _ = service.reap_worktrees(now_ms);
    Ok(reconciled)
}
