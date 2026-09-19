//! T1 delegation policy: pure bounds, eligibility, and start predicates.
//!
//! No I/O, no clock, no storage. All decisions are pure functions over
//! caller-provided inputs so they stay easily unit-testable.

/// Max chars for a delegation completion report body.
pub const REPORT_MAX_CHARS: usize = 4000;
/// Max chars for a delegation task prompt.
pub const TASK_MAX_CHARS: usize = 16384;
/// Max retained mailbox messages per worker.
pub const MAILBOX_RETENTION_COUNT: usize = 100;
/// Max age of a retained mailbox message (48h in ms).
pub const MAILBOX_RETENTION_AGE_MS: i64 = 48 * 60 * 60 * 1000;
/// Max delegation depth for the initial release: parent (depth 0) may spawn
/// workers (depth 1), and depth-1 workers must not delegate further.
pub const MAX_DELEGATION_DEPTH: i64 = 1;
/// Depth assigned to every directly launched worker in the initial release.
/// Kept as a named constant so the launch sites cannot drift from the policy.
pub const WORKER_DELEGATION_DEPTH: i64 = 1;
/// Age at which a queued delegation is reported as stale (24h in ms).
///
/// This is a reporting threshold, never an execution rule. A queued request
/// older than this is surfaced to the orchestrator and the board as waiting a
/// long time; nothing cancels it. The orchestrator decides whether a long wait
/// is a problem, because only it knows what the plan expects.
pub const QUEUE_STALE_AFTER_MS: i64 = 24 * 60 * 60 * 1000;
/// Timeout for graceful worker stop in ms.
pub const STOP_TIMEOUT_MS: i64 = 30_000;
/// Deadline for queue reconciliation in ms.
pub const RECONCILIATION_DEADLINE_MS: i64 = 30_000;

/// Stable error code: requested role does not exist.
pub const ERR_INVALID_ROLE: &str = "invalid_role";
/// Stable error code: agent is disabled.
pub const ERR_AGENT_DISABLED: &str = "agent_disabled";
/// Stable error code: agent has no ready launch profile.
pub const ERR_AGENT_NOT_READY: &str = "agent_not_ready";
/// Stable error code: delegation was cancelled.
pub const ERR_CANCELLED: &str = "cancelled";
/// Stable error code: a queued request's run was stopped before it started.
pub const ERR_RUN_STOPPED: &str = "run_stopped";
/// Stable error code: a queued request's role no longer exists.
pub const ERR_ROLE_REMOVED: &str = "role_removed";

/// Single shared predicate for "may this delegation start now".
///
/// Both expiry checks and launch admission must call this so they agree:
/// a delegation starts only when the candidate is eligible AND capacity
/// (fanout slots, queue space) is available.
pub fn can_start_now(eligible: bool, capacity_ok: bool) -> bool {
    eligible && capacity_ok
}

/// Whether a worker at `depth` may itself delegate.
///
/// Returns false at max depth by construction: `depth < max_depth`.
pub fn may_delegate_for_depth(depth: i64, max_depth: i64) -> bool {
    depth < max_depth
}

/// Whether a newly minted worker capability carries further-delegation rights.
///
/// This is the sole structural depth cap: the existing planner grant is
/// AND-ed with `depth < MAX_DELEGATION_DEPTH`, so a max-depth worker gets
/// `may_delegate = false` by construction, even when the role is a planner.
pub fn worker_may_delegate(planner_capability: bool, depth: i64) -> bool {
    planner_capability && may_delegate_for_depth(depth, MAX_DELEGATION_DEPTH)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shared_predicate_expiry_and_launch_agree() {
        assert!(can_start_now(true, true));
        assert!(!can_start_now(false, true));
        assert!(!can_start_now(true, false));
        assert!(!can_start_now(false, false));
    }

    #[test]
    fn max_depth_denies_further_delegation() {
        assert!(may_delegate_for_depth(0, 1));
        assert!(!may_delegate_for_depth(1, 1));
        assert!(!may_delegate_for_depth(2, 1));
    }

    #[test]
    fn depth_1_worker_gets_no_further_delegation() {
        // Initial release: every directly launched worker is depth 1 =
        // MAX_DELEGATION_DEPTH, so its minted capability is false by
        // construction, even for planner roles.
        assert_eq!(WORKER_DELEGATION_DEPTH, MAX_DELEGATION_DEPTH);
        assert!(!worker_may_delegate(true, WORKER_DELEGATION_DEPTH));
        assert!(!worker_may_delegate(true, 1));
        assert!(!worker_may_delegate(false, 1));
        // A depth-0 parent with the planner grant may still delegate once.
        assert!(worker_may_delegate(true, 0));
        assert!(!worker_may_delegate(false, 0));
    }

    #[test]
    fn numeric_bounds_match_spec() {
        assert_eq!(MAILBOX_RETENTION_AGE_MS, 172_800_000);
        assert_eq!(QUEUE_STALE_AFTER_MS, 86_400_000);
        assert_eq!(STOP_TIMEOUT_MS, 30_000);
        assert_eq!(RECONCILIATION_DEADLINE_MS, 30_000);
        assert_eq!(REPORT_MAX_CHARS, 4000);
        assert_eq!(TASK_MAX_CHARS, 16384);
        assert_eq!(MAILBOX_RETENTION_COUNT, 100);
    }

    #[test]
    fn staleness_is_a_signal_and_never_a_cancellation() {
        // A stale queued request must still be claimable the instant capacity
        // appears. Age carries no weight in the start decision at all, which
        // is the whole point of removing the deadline.
        assert!(can_start_now(true, true));
    }
}
