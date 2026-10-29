//! T1 delegation policy: pure bounds, eligibility, and start predicates.
//!
//! No I/O, no clock, no storage. All decisions are pure functions over
//! caller-provided inputs so they stay easily unit-testable.

/// Max chars for a delegation task prompt.
pub const TASK_MAX_CHARS: usize = 16384;
/// Max chars of one message body in the ledger.
pub const MESSAGE_MAX_CHARS: usize = 4000;
/// Unread `status` and `hint` messages one agent may hold. Past it a newer
/// status evicts the oldest one and a hint is refused.
pub const INBOX_SOFT_UNREAD_MAX: i64 = 100;
/// Unread `status`, `hint`, `directive`, `question`, and `answer` messages one
/// agent may hold. The 50 above the soft bound are reserved for the control
/// kinds, so a flood of status can never crowd out an order or an answer.
pub const INBOX_UNREAD_MAX: i64 = 150;
/// Unread control messages and results at which an agent must read its inbox
/// before it may delegate more, so the backlog stops growing.
pub const INBOX_BACKLOG_MAX: i64 = 1000;
/// Age after which an acknowledged `status` message is deleted (48h in ms).
pub const STATUS_RETENTION_MS: i64 = 48 * 60 * 60 * 1000;
/// Messages the ledger keeps per Run. Only acknowledged, unpinned ones go.
pub const RUN_MESSAGES_MAX: i64 = 5000;
/// Rows one retention pass deletes, so a pass never holds the writer for long.
pub const PRUNE_BATCH: i64 = 500;
/// The window every send rate below is counted over.
pub const SEND_WINDOW_MS: i64 = 60_000;
/// Messages one agent may send per window.
pub const SENDS_PER_AGENT: i64 = 20;
/// Messages one parent and child pair may exchange per window, in one direction.
pub const SENDS_PER_PAIR: i64 = 6;
/// Messages one Run may carry per window.
pub const SENDS_PER_RUN: i64 = 600;
/// Interrupting directives one agent may receive per window.
pub const INTERRUPTS_PER_TARGET: i64 = 3;
/// The longest directive or answer typed into a terminal agent.
pub const TERMINAL_INPUT_MAX_CHARS: usize = 1000;
/// How long a finished worker may still read back its own result.
pub const READBACK_MS: i64 = 10 * 60 * 1000;
/// A chat's write lease lapses this long after its last acquire.
pub const PARENT_LEASE_MS: i64 = 10 * 60 * 1000;
/// Max delegation depth: the number of path segments below `/root`, so
/// `/root/a/b/c/d` is the deepest agent. A worker already at this depth is
/// refused a further level. This is the single authoritative cap, and the
/// service enforces it from the caller's path, never from an argument.
pub const MAX_DELEGATION_DEPTH: i64 = 4;
/// Worktree depth is 0 in the parent worktree and 1 inside an isolated child
/// worktree. Only worktree depth 0 may start an isolated worktree, so isolated
/// worktrees never nest.
pub const MAX_WORKTREE_DEPTH: i64 = 1;
/// Isolated child worktrees one parent may have active at once.
pub const MAX_RSI_WORKTREES_PER_COHORT: i64 = 4;
/// Children one parent may have running at once unless it asks for another
/// window, and the most it may ask for.
pub const PARENT_WINDOW_DEFAULT: u32 = 8;
pub const PARENT_WINDOW_MAX: u32 = 16;
/// Agents whose turn ended and who are warm in memory, per machine. At the
/// limit no coordinator starts, so a full tree always has room for a leaf.
pub const WAITING_AGENTS_MAX: i64 = 64;
/// Queued items per Run and per parent, so a queue is bounded in rows and not in memory.
pub const QUEUE_ROWS_PER_RUN: i64 = 10_000;
pub const QUEUE_ROWS_PER_PARENT: i64 = 2_000;
/// How long an item may wait in the queue before it expires.
pub const QUEUE_DEADLINE_MS: i64 = 24 * 60 * 60 * 1000;
/// Workers allowed to run at once inside one Run. A product constant owned by
/// the orchestrator and the machine, never an organization setting.
pub const MAX_ACTIVE_WORKERS_IN_RUN: i64 = 16;
/// File-changing workers allowed at once in one shared worktree. This is a
/// correctness rule: workers in a Run share a worktree and the write lease
/// admits one writer at a time.
pub const MAX_ACTIVE_MUTATION_WORKERS_IN_RUN: i64 = 1;
/// Age at which a queued delegation is reported as stale (24h in ms).
///
/// This is a reporting threshold, never an execution rule. A queued request
/// older than this is surfaced to the orchestrator and the board as waiting a
/// long time; nothing cancels it. The orchestrator decides whether a long wait
/// is a problem, because only it knows what the plan expects.
pub const QUEUE_STALE_AFTER_MS: i64 = 24 * 60 * 60 * 1000;
/// Attempts after the first that a worker may get when its process is lost.
pub const MAX_ATTEMPT_RETRIES: i64 = 2;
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
/// delegate: the service refuses at `MAX_DELEGATION_DEPTH`. The minted bit therefore only needs to say whether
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
        // does. The depth cap itself is enforced authoritatively by the service
        // from the caller's path, not by this minted bit.
        assert!(production_may_delegate(true));
        assert!(!production_may_delegate(false));
    }

    #[test]
    fn depth_cap_allows_a_recursive_tree() {
        assert_eq!(MAX_DELEGATION_DEPTH, 4);
        assert_eq!(MAX_WORKTREE_DEPTH, 1);
        assert_eq!(MAX_RSI_WORKTREES_PER_COHORT, 4);
    }

    #[test]
    fn numeric_bounds_match_spec() {
        assert_eq!(STATUS_RETENTION_MS, 172_800_000);
        assert_eq!(QUEUE_STALE_AFTER_MS, 86_400_000);
        assert_eq!(STOP_TIMEOUT_MS, 30_000);
        assert_eq!(RECONCILIATION_DEADLINE_MS, 30_000);
        assert_eq!(MESSAGE_MAX_CHARS, 4000);
        assert_eq!(TASK_MAX_CHARS, 16384);
        assert_eq!((INBOX_SOFT_UNREAD_MAX, INBOX_UNREAD_MAX), (100, 150));
        assert_eq!(
            (INBOX_BACKLOG_MAX, RUN_MESSAGES_MAX, PRUNE_BATCH),
            (1000, 5000, 500)
        );
    }

    #[test]
    fn staleness_is_a_signal_and_never_a_cancellation() {
        // A stale queued request must still be claimable the instant capacity
        // appears. Age carries no weight in the start decision at all, which
        // is the whole point of removing the deadline.
        assert!(can_start_now(true, true));
    }
}
