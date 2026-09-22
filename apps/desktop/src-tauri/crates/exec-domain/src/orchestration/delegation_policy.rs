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
/// Max delegation depth: the control root is depth 0 and every step down the
/// durable parent chain adds one, so leaves may sit as deep as this value
/// (root -> sub-orchestrator -> sub-sub-orchestrator -> leaf). A worker already
/// at this depth is refused a further level. This is the single authoritative
/// cap; the daemon enforces it by walking the durable parent chain when a
/// worker actually tries to delegate, never by a per-capability guess.
pub const MAX_DELEGATION_DEPTH: i64 = 3;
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

/// The single decision every spawn path uses to decide whether a freshly
/// admitted child carries further-delegation rights.
///
/// The authoritative depth cap is enforced when a worker actually tries to
/// delegate: the daemon walks the durable parent chain and refuses at
/// `MAX_DELEGATION_DEPTH`. The minted bit therefore only needs to say whether
/// the role is an orchestrator at all - a planner role may coordinate, a leaf
/// role never can - so the same capability can drive the tree at any depth
/// below the cap without a per-spawn depth guess that can drift.
pub fn production_may_delegate(planner_capability: bool) -> bool {
    planner_capability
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
    fn only_orchestrator_roles_carry_delegation_rights() {
        // A planner (orchestrator-capable) child carries the bit; a leaf never
        // does. The depth cap itself is enforced authoritatively by the daemon
        // walking the durable parent chain, not by this minted bit.
        assert!(production_may_delegate(true));
        assert!(!production_may_delegate(false));
    }

    #[test]
    fn depth_cap_allows_a_recursive_tree() {
        assert_eq!(MAX_DELEGATION_DEPTH, 3);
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
