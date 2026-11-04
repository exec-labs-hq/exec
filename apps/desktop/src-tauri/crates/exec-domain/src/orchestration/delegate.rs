//! What a delegate call hands the ledger and what comes back.
//!
//! The service resolves every fresh item's role before the ledger is touched,
//! because that can need the network. The ledger then admits all of them or
//! none, in one transaction.

use super::delegate_item::{DelegateItem, Identity};
use super::role_resolver::Resolved;
use super::types::SwarmIsolation;
use crate::store::orchestration::InterfaceMode;

/// One item of a call, ready to admit.
///
/// `replay` is the receipt of an earlier call with the same key and request, in
/// which case nothing new is created. A fresh item carries the role it will run
/// as, which the service resolves before the ledger is touched because that can
/// need the network.
#[derive(Debug, Clone)]
pub struct Entry {
    pub item: DelegateItem,
    pub identity: Identity,
    pub name: String,
    pub replay: Option<Receipt>,
    pub resolved: Option<Resolved>,
}

/// Settings that decide what the dispatcher may start. Read by the caller, so
/// the same pass runs on a delegate, a settle, and a reconciler tick.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DispatchPolicy {
    pub rsi_swarm_enabled: bool,
    /// Agents that may run at once on this machine.
    pub machine_running_ceiling: i64,
    /// Conversations the live Host holds, for the Host session bound. `None`: unknown, so Host-bound work waits.
    pub loaded_sessions: Option<Vec<String>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ReceiptState {
    /// A worker exists: it has been admitted and is launching or running.
    Starting,
    Queued,
    /// Waiting for a sibling it depends on.
    Blocked,
    /// It can never run, such as a dependency that failed.
    Refused,
}

impl ReceiptState {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Starting => "starting",
            Self::Queued => "queued",
            Self::Blocked => "blocked",
            Self::Refused => "refused",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Receipt {
    pub name: String,
    pub path: String,
    pub worker_id: String,
    pub mode: Option<InterfaceMode>,
    pub isolation: SwarmIsolation,
    pub worktree_id: Option<String>,
    pub port_offset: Option<i64>,
    pub base_commit_sha: Option<String>,
    pub role_source: String,
    pub role_name: String,
    pub state: ReceiptState,
    pub queue_position: Option<i64>,
    /// Why it waits or was refused, such as `writer_busy` or `dependency_failed`.
    pub reason_code: Option<String>,
    /// The path of the agent it waits on.
    pub waiting_on: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Totals {
    pub accepted: i64,
    pub running: i64,
    pub queued: i64,
    pub blocked: i64,
    pub run_budget_left: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DelegateReply {
    pub receipts: Vec<Receipt>,
    pub totals: Totals,
    /// The caller held the write lease and handed it over to a writer it delegated.
    pub lease_released: bool,
}
