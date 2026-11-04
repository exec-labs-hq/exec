//! Which queued work starts now: one pure function over a snapshot.
//!
//! No I/O and no clock reads, so the same code runs on every settle, stop, and
//! reconciler tick, and later wherever the ledger lives. It only decides. The
//! caller applies each decision inside one transaction.
//!
//! Order of play: expired, disabled, and nested-worktree rows fail; rows whose
//! dependencies are not done wait; the rest are shared fairly across parents,
//! then started wakes first, leaves next, coordinators last. A coordinator never
//! takes the last running spot, so a full tree always has room for a leaf.

mod inputs;
mod walk;

use std::collections::BTreeMap;

pub use inputs::{Dependency, DependencyInput, DependencyState, RESULT_EXCERPT_CHARS};

use super::types::SwarmIsolation;

/// One request waiting to start a worker, or a warm worker waiting to be woken.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct QueuedRow {
    pub queue_id: String,
    /// The path the worker has, or will have. Others wait on it by this name.
    pub path: String,
    /// The delegating agent's path. Fairness and the window are per parent.
    pub parent_path: String,
    pub enqueued_at_ms: i64,
    pub deadline_at_ms: i64,
    pub isolation: SwarmIsolation,
    pub mutating: bool,
    /// Whether the worker may delegate further.
    pub coordinator: bool,
    /// A warm worker to wake, not new work. It skips every check but capacity.
    pub wake: bool,
    pub harness: String,
    /// Whether starting it attaches a Host session, the one pool bounded at 32.
    /// A terminal worker holds no Host session and never waits on it.
    pub needs_session: bool,
    pub caller_worktree_depth: i64,
    /// The worktree the caller works in, which a shared worker also works in.
    pub caller_worktree_key: String,
    pub dependencies: Vec<Dependency>,
}

/// What the ledger says right now.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Snapshot {
    pub rows: Vec<QueuedRow>,
    /// `worktree_key -> path` of the agent holding that worktree's write lease.
    pub lease_holders: BTreeMap<String, String>,
    pub active_children_by_parent: BTreeMap<String, u32>,
    /// A parent's own window, when it asked for one other than the default.
    pub window_by_parent: BTreeMap<String, u32>,
    /// Paths of the live isolated workers each parent has.
    pub active_rsi_by_parent: BTreeMap<String, Vec<String>>,
    pub rsi_swarm_enabled: bool,
    pub now_ms: i64,
}

/// What the machine and policy allow.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Capacity {
    /// Running spots free. Waiting and parked agents do not use one.
    pub global_free: u32,
    /// Host session room: 32 minus loaded, idle, parked and reserved sessions.
    /// Only rows that `needs_session` use it; the rest wait on nothing here.
    /// A new coordinator also needs headroom for its delegation chain.
    pub session_free: u32,
    /// Room for agents whose turn ended. With none, no coordinator starts.
    pub waiting_free: u32,
    pub per_parent_window: u32,
    pub max_rsi_worktrees_per_parent: u32,
    /// Slots left per harness. A harness not listed has no limit of its own.
    pub provider_free: BTreeMap<String, u32>,
    pub max_worktree_depth: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BlockReason {
    DependencyPending,
    WriterBusy,
    RsiWindowFull,
    ParentWindowFull,
}

impl BlockReason {
    pub const fn code(self) -> &'static str {
        match self {
            Self::DependencyPending => "dependency_pending",
            Self::WriterBusy => "writer_busy",
            Self::RsiWindowFull => "rsi_window_full",
            Self::ParentWindowFull => "parent_window_full",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FailCode {
    DependencyFailed,
    Expired,
    RsiSwarmDisabled,
    NestedWorktreeNotAllowed,
}

impl FailCode {
    pub const fn code(self) -> &'static str {
        match self {
            Self::DependencyFailed => "dependency_failed",
            Self::Expired => "expired",
            Self::RsiSwarmDisabled => "rsi_swarm_disabled",
            Self::NestedWorktreeNotAllowed => "nested_worktree_not_allowed",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Decision {
    Start {
        queue_id: String,
        isolation: SwarmIsolation,
        worktree_key: String,
        /// Settled dependencies' results, cut to their limits, to freeze on the worker.
        dependency_inputs: Vec<DependencyInput>,
    },
    Block {
        queue_id: String,
        waiting_on: Vec<String>,
        reason: BlockReason,
    },
    Fail {
        queue_id: String,
        code: FailCode,
    },
}

/// The worktree an isolated worker gets, derived from its queue row so the same
/// row always names the same worktree and no two rows share one.
pub fn child_worktree_key(queue_id: &str) -> String {
    format!("wt_{queue_id}")
}

/// Decide what happens to every queued row, in the order the caller applies it.
pub fn next(snapshot: &Snapshot, capacity: &Capacity) -> Vec<Decision> {
    let mut decisions = Vec::new();
    let mut ready = Vec::new();
    for row in &snapshot.rows {
        match inputs::screen(row, snapshot, capacity) {
            inputs::Screen::Fail(code) => decisions.push(Decision::Fail {
                queue_id: row.queue_id.clone(),
                code,
            }),
            inputs::Screen::Wait(waiting_on) => decisions.push(Decision::Block {
                queue_id: row.queue_id.clone(),
                waiting_on,
                reason: BlockReason::DependencyPending,
            }),
            inputs::Screen::Ready(inputs) => ready.push((row, inputs)),
        }
    }
    decisions.extend(walk::start_in_order(snapshot, capacity, ready));
    decisions
}
