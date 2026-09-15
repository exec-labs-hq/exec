//! Durable state for Loops: definitions, Runs, the work queue, and the outbox
//! that publishes a lagging copy to the organization.
//!
//! This module owns every transaction. The scheduler decides *when* something is
//! due and the worker performs the filesystem work, but the decision to admit a
//! Run, to claim a job, or to settle one is made here, inside a transaction,
//! against constraints the database enforces. Two admission paths racing is
//! exactly the moment an in-memory check gets skipped.
//!
//! Three rules shape everything below.
//!
//! **This Mac is the authority.** No admission, no state transition, and no
//! recovery waits on the network. The outbox publishes what already happened;
//! if it never drains, the Loops still run.
//!
//! **Capacity is footprint, not permits.** A `ready` Run owns no process, so it
//! does not hold a worker. What it does own is a worktree, which is why it counts
//! against the per-Project and per-host limits until it is settled.
//!
//! **Every skipped occurrence is explained.** A counter cannot answer "why did my
//! Loop not run last night", so each admission decision is recorded with a finite
//! reason code and a bounded history.

mod admission;
mod admission_logic;
mod admission_types;
mod bounds;
mod capacity;
mod conditions;
mod definitions;
mod helpers;
mod inputs;
mod job_claim;
mod listing;
mod notifications;
mod projection_types;
mod projections;
mod recovery;
mod row_mapping;
mod run_details;
mod sync;
mod types;
mod views;
mod workspace_inventory;
mod workspace_preparation;
mod workspace_recovery;
mod workspace_settlement;

#[cfg(test)]
mod tests;

#[allow(unused_imports)]
pub use admission_types::{Admission, MissedOccurrence, SkipReason};
#[allow(unused_imports)]
pub use bounds::{
    DECISIONS_KEPT_PER_LOOP, HOST_EXECUTION_LIMIT, HOST_QUEUE_LIMIT, LEASE_MS, MAX_BACKOFF_MS,
    MAX_JOB_ATTEMPTS, MAX_SYNC_ATTEMPTS, PROJECT_EXECUTION_LIMIT, PROJECT_QUEUE_LIMIT,
    WORKER_POOL_SIZE,
};
#[allow(unused_imports)]
pub use helpers::{backoff_ms, loop_workspace_thread_id};
#[allow(unused_imports)]
pub use inputs::{LoopPatch, NewLoop};
#[allow(unused_imports)]
pub use projection_types::{
    AdmissionDecision, LoopViewDetails, LoopWorkspaceEntry, OpenLoopCondition, QueueDepths,
    ReclaimableWorkspace, ReportRecord, ReportSources, RunLocation, RunNotice, SyncHealth,
    WorkspaceIdentity,
};
#[allow(unused_imports)]
pub(crate) use projections::ProjectIdentity;
#[allow(unused_imports)]
pub use types::{
    ClaimedJob, ClaimedSync, LoopRecord, LoopState, LoopType, RunCursor, RunRecord, RunStatus,
    Schedule, SyncTarget, TriggerKind,
};

// Private compatibility namespace for the mechanically extracted modules.
#[allow(unused_imports)]
pub(super) use super::{db_error, Store};
#[allow(unused_imports)]
pub(super) use admission_logic::{
    admit, owns_claim, queue_notification, record_decision, settle_run,
};
#[allow(unused_imports)]
pub(super) use bounds::{
    LOOP_PAGE_LIMIT, MAX_RECORDED_SKIPS, RUN_PAGE_LIMIT, TERMINAL_WORKSPACES_PER_PROJECT,
};
#[allow(unused_imports)]
pub(super) use capacity::{
    host_executing, host_waiting, project_waiting, EXECUTING_PREDICATE, WAITING_PREDICATE,
};
#[allow(unused_imports)]
pub(super) use helpers::{
    collect_ids, project_is_live, read_loop, read_loop_including_deleted, read_run,
    require_live_project,
};
#[allow(unused_imports)]
pub(super) use projections::{canonical_remote, enqueue_loop_projection, enqueue_run_projection};
#[allow(unused_imports)]
pub(super) use row_mapping::{
    loop_from_row, qualified_run_columns, run_from_row, LOOP_COLUMNS, RUN_COLUMNS,
};
#[allow(unused_imports)]
pub(super) use rusqlite::{params, Connection, OptionalExtension, Row, TransactionBehavior};
#[allow(unused_imports)]
pub(super) use serde::{Deserialize, Serialize};
