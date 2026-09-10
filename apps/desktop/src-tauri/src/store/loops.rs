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
//! recovery waits on the network. The outbox at the end of this file publishes
//! what already happened; if it never drains, the Loops still run.
//!
//! **Capacity is footprint, not permits.** A `ready` Run owns no process, so it
//! does not hold a worker. What it does own is a worktree, which is why it counts
//! against the per-Project and per-host limits until it is settled.
//!
//! **Every skipped occurrence is explained.** A counter cannot answer "why did my
//! Loop not run last night", so each admission decision is recorded with a finite
//! reason code and a bounded history.

use rusqlite::{params, Connection, OptionalExtension, Row, TransactionBehavior};
use serde::{Deserialize, Serialize};

use super::{db_error, Store};

// ---------------------------------------------------------------------------
// Bounds
// ---------------------------------------------------------------------------

/// Concurrent starter workers on this Mac.
///
/// This bounds Git and filesystem work, which is the only resource a starter
/// actually consumes. It is deliberately much smaller than the execution limits
/// below: those bound how many prepared workspaces may exist, which is a disk
/// question, not a concurrency one. Conflating the two is how one Project ends
/// up holding every slot on the machine while consuming no CPU at all.
pub(crate) const WORKER_POOL_SIZE: usize = 4;

/// Runs one Project may have executing at once.
///
/// Executing means a workspace is being prepared or is prepared and live. It is
/// a resource bound: worktrees on disk and Git work in flight. It is not a
/// bound on how much work a person may ask for, which is why a trigger that
/// meets this limit still gets a Run - the Run waits in the queue instead of
/// being thrown away. Conflating the two turned "ten at a time" into "ten,
/// ever", and a Project that reached it silently dropped every later occurrence.
pub(crate) const PROJECT_EXECUTION_LIMIT: i64 = 10;

/// Runs this Mac may have executing at once across every Project.
///
/// Five Projects' worth of the per-Project limit. It exists as a backstop
/// against a runaway, not as a rationing policy: somebody working across five
/// Projects at full tilt should never meet it, and a single busy Project cannot
/// reach it at all, so it can never starve another Project's Loops.
pub(crate) const HOST_EXECUTION_LIMIT: i64 = 5 * PROJECT_EXECUTION_LIMIT;

/// Runs one Project may have waiting to execute.
///
/// A Loop already admits at most one waiting Run at a time, so reaching this
/// needs a hundred Loops on one Project all due at once. It is the bound that
/// keeps a backlog from becoming unbounded work, and it is deliberately far
/// above anything a person would arrange on purpose: a queue limit a person can
/// hit during ordinary use is a queue limit that loses their work.
pub(crate) const PROJECT_QUEUE_LIMIT: i64 = 100;

/// Runs this Mac may have waiting to execute across every Project.
pub(crate) const HOST_QUEUE_LIMIT: i64 = 5 * PROJECT_QUEUE_LIMIT;

/// Attempts a queue job gets before it is failed. A tuned constant with a test,
/// not a database constraint: a ceiling in SQL turns exhaustion into a failed
/// write and makes retuning cost a migration.
pub(crate) const MAX_JOB_ATTEMPTS: i64 = 5;

/// Attempts an outbox row gets before it is dead-lettered for retryable errors.
pub(crate) const MAX_SYNC_ATTEMPTS: i64 = 8;

/// How long a claim is owned before another worker may take the job.
pub(crate) const LEASE_MS: i64 = 30_000;

/// Ceiling on exponential retry backoff.
pub(crate) const MAX_BACKOFF_MS: i64 = 60_000;

/// Finished Run workspaces kept visible per Project in the tree.
const TERMINAL_WORKSPACES_PER_PROJECT: usize = 3;

/// Admission decisions kept per Loop.
pub(crate) const DECISIONS_KEPT_PER_LOOP: i64 = 50;

/// Skipped occurrences recorded for one catch-up. A Mac closed for a month owes
/// its owner an explanation, not a month of rows: the bound keeps the diagnostic
/// from becoming the problem it is there to explain.
const MAX_RECORDED_SKIPS: u32 = 10;

/// Bound on one page of Runs.
const RUN_PAGE_LIMIT: i64 = 100;

/// Bound on one page of Loops. Far above what a person will have, and low
/// enough that a runaway cannot turn the index into an unbounded read.
const LOOP_PAGE_LIMIT: i64 = 500;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/// What triggers a Loop. `Event` is absent on purpose: there is no event service
/// to trust yet, so it cannot be persisted, only offered as coming soon.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum LoopType {
    Goal,
    Scheduled,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum LoopState {
    Enabled,
    Paused,
}

/// The local Run lifecycle.
///
/// There is no `running`. This release prepares an isolated workspace and stops
/// there, and a status that claimed otherwise would be a lie with a database
/// column behind it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum RunStatus {
    Queued,
    Preparing,
    Ready,
    Blocked,
    Failed,
    TimeLimitExceeded,
    Stopped,
}

impl RunStatus {
    fn as_str(self) -> &'static str {
        match self {
            Self::Queued => "queued",
            Self::Preparing => "preparing",
            Self::Ready => "ready",
            Self::Blocked => "blocked",
            Self::Failed => "failed",
            Self::TimeLimitExceeded => "time_limit_exceeded",
            Self::Stopped => "stopped",
        }
    }

    fn parse(value: &str) -> Result<Self, String> {
        Ok(match value {
            "queued" => Self::Queued,
            "preparing" => Self::Preparing,
            "ready" => Self::Ready,
            "blocked" => Self::Blocked,
            "failed" => Self::Failed,
            "time_limit_exceeded" => Self::TimeLimitExceeded,
            "stopped" => Self::Stopped,
            other => return Err(format!("unknown Run status: {other}")),
        })
    }

    /// A terminal Run can never change again.
    pub(crate) fn is_terminal(self) -> bool {
        matches!(self, Self::Failed | Self::TimeLimitExceeded | Self::Stopped)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum TriggerKind {
    GoalInitial,
    Schedule,
    RunNow,
}

impl TriggerKind {
    fn as_str(self) -> &'static str {
        match self {
            Self::GoalInitial => "goal_initial",
            Self::Schedule => "schedule",
            Self::RunNow => "run_now",
        }
    }

    fn parse(value: &str) -> Result<Self, String> {
        Ok(match value {
            "goal_initial" => Self::GoalInitial,
            "schedule" => Self::Schedule,
            "run_now" => Self::RunNow,
            other => return Err(format!("unknown trigger: {other}")),
        })
    }
}

/// A Loop's recurrence: local wall-clock time, a weekday mask where bit 0 is
/// Monday, and an IANA timezone. Daily is the mask 127.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Schedule {
    pub local_time: String,
    pub weekdays: i64,
    pub timezone: String,
}

/// A Loop as this Mac owns it.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LoopRecord {
    pub id: String,
    pub organization_id: String,
    pub project_id: String,
    pub name: String,
    pub objective: String,
    #[serde(rename = "type")]
    pub loop_type: LoopType,
    pub state: LoopState,
    pub schedule: Option<Schedule>,
    pub max_run_seconds: i64,
    pub version: i64,
    pub next_due_at_ms: Option<i64>,
    pub created_at_ms: i64,
    pub updated_at_ms: i64,
}

/// Where a page of Run history left off.
#[derive(Debug, Clone)]
pub(crate) struct RunCursor {
    pub created_at_ms: i64,
    pub id: String,
}

/// One occurrence of a Loop.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RunRecord {
    pub id: String,
    pub loop_id: String,
    pub project_id: String,
    pub trigger_kind: TriggerKind,
    pub status: RunStatus,
    pub scheduled_for_ms: Option<i64>,
    pub version: i64,
    pub definition_version: i64,
    pub name: String,
    pub max_run_seconds: i64,
    pub deadline_at_ms: Option<i64>,
    pub started_at_ms: Option<i64>,
    pub terminal_at_ms: Option<i64>,
    pub reason_code: Option<String>,
    pub created_at_ms: i64,
    pub updated_at_ms: i64,
}

/// Everything a device needs to publish about a Loop, or about a Run.
///
/// The outbox stores complete state rather than a transition, so a lost or
/// superseded message costs nothing to recover from.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum SyncTarget {
    Loop,
    Run,
}

impl SyncTarget {
    fn as_str(self) -> &'static str {
        match self {
            Self::Loop => "loop",
            Self::Run => "run",
        }
    }
}

/// A claimed unit of setup work.
#[derive(Debug, Clone)]
pub(crate) struct ClaimedJob {
    pub run: RunRecord,
    pub objective: String,
    pub report_timestamp_ms: i64,
    pub fence: i64,
    pub attempt: i64,
    pub worker_id: String,
}

/// A claimed outbox row, ready to send.
#[derive(Debug, Clone)]
pub(crate) struct ClaimedSync {
    pub target: SyncTarget,
    pub target_id: String,
    pub organization_id: String,
    pub loop_id: String,
    pub payload: String,
    pub payload_version: i64,
}

/// Why an occurrence did not become a Run. Finite by construction: these are
/// rendered to a person and recorded in diagnostics, and neither may carry a
/// path, an objective, or anything else the person did not choose to share.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum SkipReason {
    LoopPaused,
    ProjectUnavailable,
    RunStillActive,
    RunAlreadyQueued,
    /// The backlog itself is full, which is the only capacity reason that can
    /// refuse a trigger. Earlier builds also refused on execution capacity and
    /// recorded `project_at_capacity` or `host_at_capacity`; those codes still
    /// appear in stored history and the interface still reads them, but
    /// nothing produces them any more - a busy Project makes a Run wait.
    ProjectQueueFull,
    HostQueueFull,
    NonexistentLocalTime,
    ExecUnavailable,
    /// An older occurrence that a newer one replaced during catch-up.
    SupersededByNewerOccurrence,
}

impl SkipReason {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::LoopPaused => "loop_paused",
            Self::ProjectUnavailable => "project_unavailable",
            Self::RunStillActive => "run_still_active",
            Self::RunAlreadyQueued => "run_already_queued",
            Self::ProjectQueueFull => "project_queue_full",
            Self::HostQueueFull => "host_queue_full",
            Self::NonexistentLocalTime => "nonexistent_local_time",
            Self::ExecUnavailable => "exec_unavailable",
            Self::SupersededByNewerOccurrence => "superseded_by_newer_occurrence",
        }
    }
}

/// One occurrence that passed without becoming a Run, as the store records it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct MissedOccurrence {
    /// Absent only when the local time did not exist on that date, which is the
    /// one case where there is no instant to name.
    pub occurrence_ms: Option<i64>,
    pub reason: SkipReason,
}

/// The outcome of asking for a Run.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Admission {
    /// A new Run was admitted.
    Admitted(String),
    /// The trigger was already admitted; this is the Run it produced. Returned
    /// for a repeated request id, which is what a retried command looks like.
    Existing(String),
    /// Nothing was admitted, and this is why.
    Skipped(SkipReason),
}

// ---------------------------------------------------------------------------
// Row mapping
// ---------------------------------------------------------------------------

const LOOP_COLUMNS: &str =
    "id, organization_id, repository_id, name, objective, loop_type, state, \
     schedule_local_time, schedule_weekdays, schedule_timezone, max_run_seconds, version, \
     next_due_at_ms, created_at_ms, updated_at_ms";

fn loop_from_row(row: &Row<'_>) -> rusqlite::Result<LoopRecord> {
    let loop_type: String = row.get(5)?;
    let state: String = row.get(6)?;
    let local_time: Option<String> = row.get(7)?;
    let weekdays: Option<i64> = row.get(8)?;
    let timezone: Option<String> = row.get(9)?;
    Ok(LoopRecord {
        id: row.get(0)?,
        organization_id: row.get(1)?,
        project_id: row.get(2)?,
        name: row.get(3)?,
        objective: row.get(4)?,
        loop_type: if loop_type == "scheduled" {
            LoopType::Scheduled
        } else {
            LoopType::Goal
        },
        state: if state == "paused" {
            LoopState::Paused
        } else {
            LoopState::Enabled
        },
        schedule: match (local_time, weekdays, timezone) {
            (Some(local_time), Some(weekdays), Some(timezone)) => Some(Schedule {
                local_time,
                weekdays,
                timezone,
            }),
            _ => None,
        },
        max_run_seconds: row.get(10)?,
        version: row.get(11)?,
        next_due_at_ms: row.get(12)?,
        created_at_ms: row.get(13)?,
        updated_at_ms: row.get(14)?,
    })
}

const RUN_COLUMNS: &str = "id, loop_id, repository_id, trigger_kind, status, scheduled_for_ms, \
     version, definition_version, snapshot_name, snapshot_max_run_seconds, deadline_at_ms, \
     started_at_ms, terminal_at_ms, reason_code, created_at_ms, updated_at_ms";

fn run_from_row(row: &Row<'_>) -> rusqlite::Result<RunRecord> {
    let trigger: String = row.get(3)?;
    let status: String = row.get(4)?;
    let map_error = |message: String| {
        rusqlite::Error::FromSqlConversionFailure(0, rusqlite::types::Type::Text, message.into())
    };
    Ok(RunRecord {
        id: row.get(0)?,
        loop_id: row.get(1)?,
        project_id: row.get(2)?,
        trigger_kind: TriggerKind::parse(&trigger).map_err(map_error)?,
        status: RunStatus::parse(&status).map_err(map_error)?,
        scheduled_for_ms: row.get(5)?,
        version: row.get(6)?,
        definition_version: row.get(7)?,
        name: row.get(8)?,
        max_run_seconds: row.get(9)?,
        deadline_at_ms: row.get(10)?,
        started_at_ms: row.get(11)?,
        terminal_at_ms: row.get(12)?,
        reason_code: row.get(13)?,
        created_at_ms: row.get(14)?,
        updated_at_ms: row.get(15)?,
    })
}

// ---------------------------------------------------------------------------
// Capacity
// ---------------------------------------------------------------------------

/// Runs that are executing, expressed once so the dispatcher and every display
/// can never disagree about what "busy" means.
///
/// Executing is `preparing` or `ready`: Git work in flight, or a workspace on
/// disk that is live. Three states are deliberately absent.
///
/// `queued` is absent because a waiting Run consumes nothing. It has no
/// worktree, no process, and no lease. Counting it was the bug that turned a
/// bounded queue into a hard ceiling on how much work a Project could ever be
/// asked to do.
///
/// `blocked` is absent because it is a state that waits for a person, and a
/// person may take days. A blocked Run that still holds a worktree does occupy
/// disk, but disk is bounded by retention (the reaper), not by execution slots.
/// Charging an execution slot for it was how ten blocked Runs could stop a
/// Project from ever running anything again.
///
/// A `ready` Run past its own deadline is excluded even before a sweeper
/// settles it. Without that, a Mac asleep across a deadline wakes up with slots
/// held by Runs that are, by their own configuration, already over.
const EXECUTING_PREDICATE: &str = "(status IN ('preparing', 'ready') \
     AND NOT (status = 'ready' AND deadline_at_ms IS NOT NULL AND deadline_at_ms <= ?1))";

/// Runs waiting for an execution slot. Bounded separately, and far higher,
/// because waiting costs nothing but forgetting costs a person their work.
const WAITING_PREDICATE: &str = "status = 'queued'";

fn count_runs(
    connection: &Connection,
    scope_column: &str,
    scope_id: &str,
    predicate: &str,
    now_ms: i64,
) -> Result<i64, String> {
    connection
        .query_row(
            &format!("SELECT COUNT(*) FROM loop_runs WHERE {scope_column} = ?2 AND {predicate}"),
            params![now_ms, scope_id],
            |row| row.get(0),
        )
        .map_err(db_error)
}

fn host_executing(connection: &Connection, user_id: &str, now_ms: i64) -> Result<i64, String> {
    count_runs(connection, "user_id", user_id, EXECUTING_PREDICATE, now_ms)
}

fn project_waiting(connection: &Connection, project_id: &str) -> Result<i64, String> {
    count_runs(
        connection,
        "repository_id",
        project_id,
        WAITING_PREDICATE,
        0,
    )
}

fn host_waiting(connection: &Connection, user_id: &str) -> Result<i64, String> {
    count_runs(connection, "user_id", user_id, WAITING_PREDICATE, 0)
}

// ---------------------------------------------------------------------------
// Store operations
// ---------------------------------------------------------------------------

/// A validated request to create a Loop. The caller has already checked the
/// fields; this type exists so a create cannot be assembled from loose strings
/// at a call site.
#[derive(Debug, Clone)]
pub(crate) struct NewLoop {
    pub id: String,
    pub organization_id: String,
    pub project_id: String,
    pub name: String,
    pub objective: String,
    pub loop_type: LoopType,
    pub schedule: Option<Schedule>,
    pub max_run_seconds: i64,
    /// The first occurrence, already resolved to UTC by the scheduler. Absent for
    /// a Goal Loop, which runs once immediately.
    pub next_due_at_ms: Option<i64>,
}

/// A validated edit. Absent fields are unchanged.
#[derive(Debug, Clone, Default)]
pub(crate) struct LoopPatch {
    /// What the caller believes this Loop's trigger is.
    ///
    /// An edit may not change it. A Goal Loop and a scheduled Loop differ in
    /// when a Run is admitted and in what their existing Runs meant, and
    /// quietly ignoring a changed trigger - which is what happened before -
    /// showed a person a saved form that had discarded half of what they
    /// chose. Refusing says so.
    pub loop_type: Option<LoopType>,
    pub name: Option<String>,
    pub objective: Option<String>,
    pub state: Option<LoopState>,
    pub schedule: Option<Schedule>,
    pub max_run_seconds: Option<i64>,
    /// Recomputed by the caller whenever the schedule or state changes, because
    /// the occurrence calculator lives with the scheduler, not with storage.
    pub next_due_at_ms: Option<Option<i64>>,
}

impl Store {
    /// Create a Loop, and for a Goal Loop admit its first Run, in one
    /// transaction.
    ///
    /// A Goal Loop that was created but whose first Run was not admitted would be
    /// a Loop that looks like it is working and never does anything, which is the
    /// worst of the available failure modes.
    pub(crate) fn create_loop(
        &self,
        user_id: &str,
        input: &NewLoop,
        now_ms: i64,
    ) -> Result<LoopRecord, String> {
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        require_live_project(&transaction, user_id, &input.project_id)?;
        let (local_time, weekdays, timezone) = match &input.schedule {
            Some(schedule) => (
                Some(schedule.local_time.as_str()),
                Some(schedule.weekdays),
                Some(schedule.timezone.as_str()),
            ),
            None => (None, None, None),
        };
        transaction
            .execute(
                "INSERT INTO loops(id, user_id, organization_id, repository_id, name, objective, \
                   loop_type, state, schedule_local_time, schedule_weekdays, schedule_timezone, \
                   max_run_seconds, version, next_due_at_ms, schedule_cursor_ms, \
                   created_at_ms, updated_at_ms) \
                 VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7, 'enabled', ?8, ?9, ?10, ?11, 1, ?12, NULL, ?13, ?13)",
                params![
                    input.id,
                    user_id,
                    input.organization_id,
                    input.project_id,
                    input.name,
                    input.objective,
                    match input.loop_type {
                        LoopType::Goal => "goal",
                        LoopType::Scheduled => "scheduled",
                    },
                    local_time,
                    weekdays,
                    timezone,
                    input.max_run_seconds,
                    input.next_due_at_ms,
                    now_ms,
                ],
            )
            .map_err(db_error)?;
        let record = read_loop(&transaction, user_id, &input.id)?
            .ok_or_else(|| "Loop could not be created".to_string())?;
        enqueue_loop_projection(&transaction, user_id, &record, false, now_ms)?;
        if record.loop_type == LoopType::Goal {
            let outcome = admit(
                &transaction,
                user_id,
                &record,
                TriggerKind::GoalInitial,
                None,
                &format!("goal:{user_id}:{}", record.id),
                now_ms,
            )?;
            // Every admission decision is recorded, including this one. A Goal
            // Loop whose first Run was refused for capacity would otherwise show
            // a person nothing at all where the explanation should be.
            record_decision(&transaction, &record.id, None, &outcome, now_ms)?;
        }
        transaction.commit().map_err(db_error)?;
        Ok(record)
    }

    /// Apply an edit, refusing a stale expected version.
    ///
    /// Editing never rewrites a Run that already exists: Runs carry their own
    /// snapshot of what they were asked to do.
    pub(crate) fn update_loop(
        &self,
        user_id: &str,
        loop_id: &str,
        expected_version: i64,
        patch: &LoopPatch,
        now_ms: i64,
    ) -> Result<LoopRecord, String> {
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let current = read_loop(&transaction, user_id, loop_id)?
            .ok_or_else(|| "That Loop is no longer available.".to_string())?;
        if current.version != expected_version {
            return Err("This Loop changed since you loaded it. Reload and try again.".to_string());
        }
        if patch
            .loop_type
            .is_some_and(|requested| requested != current.loop_type)
        {
            return Err(
                "A Loop keeps the trigger it was created with. Create a new Loop to change it."
                    .to_string(),
            );
        }
        let schedule = patch.schedule.clone().or(current.schedule.clone());
        let (local_time, weekdays, timezone) = match (&current.loop_type, &schedule) {
            (LoopType::Scheduled, Some(schedule)) => (
                Some(schedule.local_time.clone()),
                Some(schedule.weekdays),
                Some(schedule.timezone.clone()),
            ),
            _ => (None, None, None),
        };
        transaction
            .execute(
                "UPDATE loops SET name = ?3, objective = ?4, state = ?5, \
                   schedule_local_time = ?6, schedule_weekdays = ?7, schedule_timezone = ?8, \
                   max_run_seconds = ?9, next_due_at_ms = ?10, version = version + 1, \
                   updated_at_ms = ?11 \
                 WHERE id = ?1 AND user_id = ?2 AND deleted_at_ms IS NULL",
                params![
                    loop_id,
                    user_id,
                    patch.name.as_ref().unwrap_or(&current.name),
                    patch.objective.as_ref().unwrap_or(&current.objective),
                    match patch.state.unwrap_or(current.state) {
                        LoopState::Enabled => "enabled",
                        LoopState::Paused => "paused",
                    },
                    local_time,
                    weekdays,
                    timezone,
                    patch.max_run_seconds.unwrap_or(current.max_run_seconds),
                    patch.next_due_at_ms.unwrap_or(current.next_due_at_ms),
                    now_ms,
                ],
            )
            .map_err(db_error)?;
        let updated = read_loop(&transaction, user_id, loop_id)?
            .ok_or_else(|| "That Loop is no longer available.".to_string())?;
        enqueue_loop_projection(&transaction, user_id, &updated, false, now_ms)?;
        transaction.commit().map_err(db_error)?;
        Ok(updated)
    }

    /// Tombstone a Loop and settle the work it owns.
    ///
    /// A queued Run is stopped, because nobody asked for work from a Loop they
    /// just deleted. A Run that is already preparing or ready is left alone: it
    /// owns a workspace on disk, and silently discarding somebody's prepared work
    /// is not a deletion they asked for.
    pub(crate) fn delete_loop(
        &self,
        user_id: &str,
        loop_id: &str,
        expected_version: i64,
        now_ms: i64,
    ) -> Result<(), String> {
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let current = read_loop(&transaction, user_id, loop_id)?
            .ok_or_else(|| "That Loop is no longer available.".to_string())?;
        if current.version != expected_version {
            return Err("This Loop changed since you loaded it. Reload and try again.".to_string());
        }
        let queued: Vec<String> = collect_ids(
            &transaction,
            "SELECT id FROM loop_runs WHERE loop_id = ?1 AND status = 'queued'",
            params![loop_id],
        )?;
        for run_id in &queued {
            transaction
                .execute(
                    "UPDATE loop_run_jobs SET state = 'cancelled', claimed_by = NULL, \
                       lease_until_ms = NULL, updated_at_ms = ?2 \
                     WHERE run_id = ?1 AND state = 'queued'",
                    params![run_id, now_ms],
                )
                .map_err(db_error)?;
            settle_run(
                &transaction,
                user_id,
                run_id,
                RunStatus::Stopped,
                Some("loop_deleted"),
                now_ms,
            )?;
        }
        transaction
            .execute(
                "UPDATE loops SET deleted_at_ms = ?3, state = 'paused', next_due_at_ms = NULL, \
                   version = version + 1, updated_at_ms = ?3 \
                 WHERE id = ?1 AND user_id = ?2",
                params![loop_id, user_id, now_ms],
            )
            .map_err(db_error)?;
        let deleted = read_loop_including_deleted(&transaction, user_id, loop_id)?
            .ok_or_else(|| "That Loop is no longer available.".to_string())?;
        enqueue_loop_projection(&transaction, user_id, &deleted, true, now_ms)?;
        transaction.commit().map_err(db_error)?;
        Ok(())
    }

    /// Every Loop this person owns in one organization, newest change first.
    ///
    /// Scoped by organization because that is what the person chose in the
    /// interface. A Loop belongs to exactly one organization, and showing the
    /// Loops of a workspace somebody is not currently in - or worse, letting
    /// them act on one - is a boundary violation whether or not the rows all
    /// belong to the same account.
    pub(crate) fn list_loops(
        &self,
        user_id: &str,
        organization_id: &str,
    ) -> Result<Vec<LoopRecord>, String> {
        let connection = self.lock_connection()?;
        let mut statement = connection
            .prepare(&format!(
                "SELECT {LOOP_COLUMNS} FROM loops \
                 WHERE user_id = ?1 AND organization_id = ?2 AND deleted_at_ms IS NULL \
                 ORDER BY updated_at_ms DESC, id DESC LIMIT ?3"
            ))
            .map_err(db_error)?;
        let rows = statement
            .query_map(
                params![user_id, organization_id, LOOP_PAGE_LIMIT],
                loop_from_row,
            )
            .map_err(db_error)?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(db_error)
    }

    /// The scheduled Loops that are due now, oldest due first.
    ///
    /// Background scheduling deliberately crosses every organization this
    /// person belongs to: a Loop does not stop keeping time because its owner
    /// is looking at a different workspace.
    ///
    /// Due-ness is asked of the database rather than filtered in Rust. Reading
    /// a page of all Loops ordered by recent change and filtering it here is
    /// how an older Loop starves: admitting a Run updates the Loop, so the
    /// busiest Loops keep re-entering the first page and the quiet Loop below
    /// it is never examined. Ordering by when something is due, and taking only
    /// what is due, makes the oldest unserved occurrence the first one served.
    pub(crate) fn due_scheduled_loops(
        &self,
        user_id: &str,
        now_ms: i64,
        limit: i64,
    ) -> Result<Vec<LoopRecord>, String> {
        let connection = self.lock_connection()?;
        let mut statement = connection
            .prepare(&format!(
                "SELECT {LOOP_COLUMNS} FROM loops \
                 WHERE user_id = ?1 AND deleted_at_ms IS NULL \
                   AND loop_type = 'scheduled' AND state = 'enabled' \
                   AND (next_due_at_ms IS NULL OR next_due_at_ms <= ?2) \
                 ORDER BY (next_due_at_ms IS NULL) DESC, next_due_at_ms ASC, id ASC \
                 LIMIT ?3"
            ))
            .map_err(db_error)?;
        let rows = statement
            .query_map(params![user_id, now_ms, limit.clamp(1, 500)], loop_from_row)
            .map_err(db_error)?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(db_error)
    }

    pub(crate) fn get_loop(
        &self,
        user_id: &str,
        loop_id: &str,
    ) -> Result<Option<LoopRecord>, String> {
        let connection = self.lock_connection()?;
        read_loop(&connection, user_id, loop_id)
    }

    /// One page of one Loop's Runs, newest first.
    ///
    /// Paging is keyset rather than offset: `after` is the last row the caller
    /// already has, and the next page continues strictly below it. An offset
    /// over a list that grows at the top skips or repeats rows exactly when a
    /// Run is admitted while somebody is reading history.
    pub(crate) fn list_loop_runs(
        &self,
        user_id: &str,
        loop_id: &str,
        limit: i64,
        after: Option<RunCursor>,
    ) -> Result<Vec<RunRecord>, String> {
        let connection = self.lock_connection()?;
        let (created_at_ms, id) = match &after {
            Some(cursor) => (Some(cursor.created_at_ms), Some(cursor.id.as_str())),
            None => (None, None),
        };
        let mut statement = connection
            .prepare(&format!(
                "SELECT {RUN_COLUMNS} FROM loop_runs WHERE user_id = ?1 AND loop_id = ?2 \
                   AND (?4 IS NULL OR (created_at_ms, id) < (?4, ?5)) \
                 ORDER BY created_at_ms DESC, id DESC LIMIT ?3"
            ))
            .map_err(db_error)?;
        let rows = statement
            .query_map(
                params![
                    user_id,
                    loop_id,
                    limit.clamp(1, RUN_PAGE_LIMIT),
                    created_at_ms,
                    id
                ],
                run_from_row,
            )
            .map_err(db_error)?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(db_error)
    }

    /// Admit a scheduled occurrence, or record why it was skipped.
    ///
    /// `scheduled_for_ms` is the resolved UTC instant and is the occurrence's
    /// identity, so a clock that jumps backwards, or a reconciliation pass that
    /// runs twice, produces one Run rather than two.
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn admit_scheduled_occurrence(
        &self,
        user_id: &str,
        loop_id: &str,
        scheduled_for_ms: i64,
        // missed: occurrences that passed without becoming Runs, each with its
        // own instant and its own reason. They are recorded rather than
        // admitted, because the person wanted this Loop to have run recently
        // and not to face a week of backlog. Recording them with the moment
        // they were due is what makes "it did not run on Tuesday" answerable.
        missed: &[MissedOccurrence],
        next_due_at_ms: Option<i64>,
        now_ms: i64,
    ) -> Result<Admission, String> {
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let record = read_loop(&transaction, user_id, loop_id)?
            .ok_or_else(|| "That Loop is no longer available.".to_string())?;
        let key = format!("schedule:{user_id}:{loop_id}:{scheduled_for_ms}");
        let outcome = admit(
            &transaction,
            user_id,
            &record,
            TriggerKind::Schedule,
            Some(scheduled_for_ms),
            &key,
            now_ms,
        )?;
        // The cursor advances whether or not the occurrence was admitted. A
        // skipped occurrence that stayed due would be retried forever, and the
        // decision row is what preserves the fact that it happened.
        transaction
            .execute(
                "UPDATE loops SET schedule_cursor_ms = ?3, next_due_at_ms = ?4, updated_at_ms = ?5 \
                 WHERE id = ?1 AND user_id = ?2",
                params![loop_id, user_id, scheduled_for_ms, next_due_at_ms, now_ms],
            )
            .map_err(db_error)?;
        // Bounded: a Mac closed for a month owes its owner an explanation, not a
        // month of rows.
        for miss in missed.iter().take(MAX_RECORDED_SKIPS as usize) {
            record_decision(
                &transaction,
                loop_id,
                miss.occurrence_ms,
                &Admission::Skipped(miss.reason),
                now_ms,
            )?;
        }
        record_decision(
            &transaction,
            loop_id,
            Some(scheduled_for_ms),
            &outcome,
            now_ms,
        )?;
        transaction.commit().map_err(db_error)?;
        Ok(outcome)
    }

    /// Run now. `request_id` makes a retried command return the same Run instead
    /// of admitting a second one.
    pub(crate) fn start_loop_run(
        &self,
        user_id: &str,
        loop_id: &str,
        request_id: &str,
        now_ms: i64,
    ) -> Result<Admission, String> {
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let record = read_loop(&transaction, user_id, loop_id)?
            .ok_or_else(|| "That Loop is no longer available.".to_string())?;
        let key = format!("manual:{user_id}:{request_id}");
        let outcome = admit(
            &transaction,
            user_id,
            &record,
            TriggerKind::RunNow,
            None,
            &key,
            now_ms,
        )?;
        record_decision(&transaction, loop_id, None, &outcome, now_ms)?;
        transaction.commit().map_err(db_error)?;
        Ok(outcome)
    }

    /// Stop a Run the person asked to stop.
    ///
    /// `preparing` is deliberately not stoppable. It is the one state that owns
    /// in-flight filesystem work, and stopping it would mean abandoning a
    /// half-created worktree with nobody responsible for it.
    pub(crate) fn stop_loop_run(
        &self,
        user_id: &str,
        run_id: &str,
        expected_version: i64,
        now_ms: i64,
    ) -> Result<RunRecord, String> {
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let run = read_run(&transaction, user_id, run_id)?
            .ok_or_else(|| "That Run is no longer available.".to_string())?;
        if run.version != expected_version {
            return Err("This Run changed since you loaded it. Reload and try again.".to_string());
        }
        match run.status {
            RunStatus::Preparing => {
                return Err("This Run is still preparing its workspace.".to_string())
            }
            status if status.is_terminal() => return Ok(run),
            _ => {}
        }
        transaction
            .execute(
                "UPDATE loop_run_jobs SET state = 'cancelled', claimed_by = NULL, \
                   lease_until_ms = NULL, updated_at_ms = ?2 \
                 WHERE run_id = ?1 AND state = 'queued'",
                params![run_id, now_ms],
            )
            .map_err(db_error)?;
        settle_run(
            &transaction,
            user_id,
            run_id,
            RunStatus::Stopped,
            Some("stopped_by_person"),
            now_ms,
        )?;
        let updated = read_run(&transaction, user_id, run_id)?
            .ok_or_else(|| "That Run is no longer available.".to_string())?;
        transaction.commit().map_err(db_error)?;
        Ok(updated)
    }

    /// Return a blocked Run to the queue after the person resolved what blocked
    /// it. Blocked is the only state this accepts: everything else is either
    /// already moving or already finished.
    pub(crate) fn retry_loop_run(
        &self,
        user_id: &str,
        run_id: &str,
        expected_version: i64,
        now_ms: i64,
    ) -> Result<RunRecord, String> {
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let run = read_run(&transaction, user_id, run_id)?
            .ok_or_else(|| "That Run is no longer available.".to_string())?;
        if run.version != expected_version {
            return Err("This Run changed since you loaded it. Reload and try again.".to_string());
        }
        if run.status != RunStatus::Blocked {
            return Err("Only a blocked Run can be retried.".to_string());
        }
        transaction
            .execute(
                "UPDATE loop_runs SET status = 'queued', reason_code = NULL, \
                   version = version + 1, updated_at_ms = ?2 WHERE id = ?1",
                params![run_id, now_ms],
            )
            .map_err(db_error)?;
        transaction
            .execute(
                "INSERT INTO loop_run_jobs(run_id, state, attempt, fence, not_before_ms, \
                   created_at_ms, updated_at_ms) \
                 VALUES(?1, 'queued', 0, 0, ?2, ?2, ?2) \
                 ON CONFLICT(run_id) DO UPDATE SET state = 'queued', attempt = 0, \
                   claimed_by = NULL, lease_until_ms = NULL, not_before_ms = ?2, \
                   last_reason_code = NULL, updated_at_ms = ?2",
                params![run_id, now_ms],
            )
            .map_err(db_error)?;
        let updated = read_run(&transaction, user_id, run_id)?
            .ok_or_else(|| "That Run is no longer available.".to_string())?;
        enqueue_run_projection(&transaction, user_id, &updated, now_ms)?;
        transaction.commit().map_err(db_error)?;
        Ok(updated)
    }

    // -- queue ---------------------------------------------------------------

    /// Claim one job, or return nothing.
    ///
    /// Selection prefers the Project with the fewest Runs already preparing, then
    /// the oldest job. That is load balancing rather than a fairness cursor: it
    /// needs no extra table, cannot go stale, and answers the question that
    /// actually matters, which is who is currently being served.
    pub(crate) fn claim_loop_job(
        &self,
        user_id: &str,
        worker_id: &str,
        now_ms: i64,
    ) -> Result<Option<ClaimedJob>, String> {
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        // This is the dispatcher, and it is the only place execution capacity
        // is decided. Nothing above it refuses work; this decides when work
        // starts.
        //
        // The host limit is checked first because no Project has a slot when
        // the Mac has none.
        if host_executing(&transaction, user_id, now_ms)? >= HOST_EXECUTION_LIMIT {
            transaction.commit().map_err(db_error)?;
            return Ok(None);
        }
        // The per-Project limit is part of the candidate query rather than a
        // check on the winner. Checking afterwards is head-of-line blocking:
        // one saturated Project owning the oldest waiting Run would stop every
        // other Project's Loops from starting. Here a full Project is simply
        // not a candidate, and the next Project's Run is picked instead.
        //
        // Ordering is fairness first, then arrival: fewest Runs already
        // executing for that Project, then the Run that has waited longest.
        let candidate: Option<(String, i64, i64)> = transaction
            .query_row(
                &format!(
                    "SELECT j.run_id, j.fence, j.attempt \
                     FROM loop_run_jobs j \
                     JOIN loop_runs r ON r.id = j.run_id \
                     JOIN loops l ON l.id = r.loop_id \
                     JOIN repositories p ON p.id = r.repository_id \
                     WHERE j.state = 'queued' AND j.not_before_ms <= ?1 AND r.user_id = ?2 \
                       AND r.status = 'queued' AND l.state = 'enabled' \
                       AND l.deleted_at_ms IS NULL AND p.deleted_at IS NULL \
                       AND (SELECT COUNT(*) FROM loop_runs busy \
                            WHERE busy.repository_id = r.repository_id \
                              AND {EXECUTING_PREDICATE}) < ?3 \
                     ORDER BY (SELECT COUNT(*) FROM loop_runs busy \
                               WHERE busy.repository_id = r.repository_id \
                                 AND {EXECUTING_PREDICATE}), \
                              r.created_at_ms, r.id \
                     LIMIT 1"
                ),
                params![now_ms, user_id, PROJECT_EXECUTION_LIMIT],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .optional()
            .map_err(db_error)?;
        let Some((run_id, fence, attempt)) = candidate else {
            transaction.commit().map_err(db_error)?;
            return Ok(None);
        };
        let fence = fence + 1;
        transaction
            .execute(
                "UPDATE loop_run_jobs SET state = 'claimed', claimed_by = ?2, \
                   lease_until_ms = ?3, fence = ?4, attempt = attempt + 1, updated_at_ms = ?5 \
                 WHERE run_id = ?1 AND state = 'queued'",
                params![run_id, worker_id, now_ms + LEASE_MS, fence, now_ms],
            )
            .map_err(db_error)?;
        // Capacity is reserved here, before any filesystem work begins, so two
        // workers cannot both discover room for the last slot.
        transaction
            .execute(
                "UPDATE loop_runs SET status = 'preparing', version = version + 1, \
                   updated_at_ms = ?2 WHERE id = ?1 AND status = 'queued'",
                params![run_id, now_ms],
            )
            .map_err(db_error)?;
        let claimed = read_run(&transaction, user_id, &run_id)?
            .ok_or_else(|| "That Run is no longer available.".to_string())?;
        let (objective, report_timestamp_ms): (String, i64) = transaction
            .query_row(
                "SELECT snapshot_objective, report_timestamp_ms FROM loop_runs WHERE id = ?1",
                params![run_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .map_err(db_error)?;
        enqueue_run_projection(&transaction, user_id, &claimed, now_ms)?;
        transaction.commit().map_err(db_error)?;
        Ok(Some(ClaimedJob {
            run: claimed,
            objective,
            report_timestamp_ms,
            fence,
            attempt: attempt + 1,
            worker_id: worker_id.to_string(),
        }))
    }

    /// Extend a claim this worker still owns. A false result means the claim was
    /// taken away and the worker must stop touching the Run.
    pub(crate) fn renew_loop_job(
        &self,
        run_id: &str,
        worker_id: &str,
        fence: i64,
        now_ms: i64,
    ) -> Result<bool, String> {
        let connection = self.lock_connection()?;
        let changed = connection
            .execute(
                "UPDATE loop_run_jobs SET lease_until_ms = ?4, updated_at_ms = ?5 \
                 WHERE run_id = ?1 AND state = 'claimed' AND claimed_by = ?2 AND fence = ?3",
                params![run_id, worker_id, fence, now_ms + LEASE_MS, now_ms],
            )
            .map_err(db_error)?;
        Ok(changed == 1)
    }

    /// Claim the Loop's workspace for this Run, before the Git work that
    /// creates or reuses it.
    ///
    /// The row exists first so a crash leaves evidence of what was being built
    /// rather than an anonymous directory nobody can attribute.
    ///
    /// The identity comes back out rather than in, because the first Run of a
    /// Loop invents it and every later Run has to inherit it. A Run that
    /// allocated its own directory name would silently start a second workspace
    /// for the same Loop - which is the whole cost this ownership removes.
    pub(crate) fn reserve_loop_workspace(
        &self,
        loop_id: &str,
        run_id: &str,
        proposed_thread_id: &str,
        proposed_branch: &str,
        fence: i64,
        now_ms: i64,
    ) -> Result<WorkspaceIdentity, String> {
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        transaction
            .execute(
                "INSERT INTO loop_workspaces(loop_id, thread_id, branch_name, state, \
                   last_run_id, claim_fence, created_at_ms, updated_at_ms) \
                 VALUES(?1, ?2, ?3, 'reserved', ?4, ?5, ?6, ?6) \
                 ON CONFLICT(loop_id) DO UPDATE SET last_run_id = ?4, claim_fence = ?5, \
                   updated_at_ms = ?6",
                params![
                    loop_id,
                    proposed_thread_id,
                    proposed_branch,
                    run_id,
                    fence,
                    now_ms
                ],
            )
            .map_err(db_error)?;
        let identity = transaction
            .query_row(
                "SELECT thread_id, branch_name FROM loop_workspaces WHERE loop_id = ?1",
                params![loop_id],
                |row| {
                    Ok(WorkspaceIdentity {
                        thread_id: row.get(0)?,
                        branch_name: row.get(1)?,
                    })
                },
            )
            .map_err(db_error)?;
        transaction.commit().map_err(db_error)?;
        Ok(identity)
    }

    /// Settle a successful preparation: the workspace exists, the report is
    /// written, and the Run is ready for a person to look at.
    ///
    /// Everything lands in one transaction, including the deadline, the report
    /// metadata, the notification effect, and the projection owed to the team. A
    /// Run that was ready but whose report was not recorded would show a person a
    /// workspace with nothing explaining it.
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn settle_loop_run_ready(
        &self,
        user_id: &str,
        run_id: &str,
        worker_id: &str,
        fence: i64,
        report: &ReportRecord,
        now_ms: i64,
    ) -> Result<bool, String> {
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        if !owns_claim(&transaction, run_id, worker_id, fence)? {
            transaction.commit().map_err(db_error)?;
            return Ok(false);
        }
        let max_run_seconds: i64 = transaction
            .query_row(
                "SELECT snapshot_max_run_seconds FROM loop_runs WHERE id = ?1",
                params![run_id],
                |row| row.get(0),
            )
            .map_err(db_error)?;
        transaction
            .execute(
                "UPDATE loop_runs SET status = 'ready', started_at_ms = ?2, deadline_at_ms = ?3, \
                   reason_code = NULL, version = version + 1, updated_at_ms = ?2 \
                 WHERE id = ?1 AND status = 'preparing'",
                params![run_id, now_ms, now_ms + max_run_seconds * 1000],
            )
            .map_err(db_error)?;
        transaction
            .execute(
                "UPDATE loop_workspaces SET state = 'provisioned', updated_at_ms = ?2 \
                 WHERE loop_id = (SELECT loop_id FROM loop_runs WHERE id = ?1)",
                params![run_id, now_ms],
            )
            .map_err(db_error)?;
        transaction
            .execute(
                "INSERT INTO loop_run_reports(run_id, relative_path, byte_length, sha256, \
                   written_at_ms, commit_sha) \
                 VALUES(?1, ?2, ?3, ?4, ?5, ?6) \
                 ON CONFLICT(run_id) DO UPDATE SET relative_path = ?2, byte_length = ?3, \
                   sha256 = ?4, written_at_ms = ?5, commit_sha = ?6",
                params![
                    run_id,
                    report.relative_path,
                    report.byte_length,
                    report.sha256,
                    now_ms,
                    report.commit_sha,
                ],
            )
            .map_err(db_error)?;
        transaction
            .execute(
                "UPDATE loop_run_jobs SET state = 'succeeded', claimed_by = NULL, \
                   lease_until_ms = NULL, updated_at_ms = ?2 WHERE run_id = ?1",
                params![run_id, now_ms],
            )
            .map_err(db_error)?;
        let run = read_run(&transaction, user_id, run_id)?
            .ok_or_else(|| "That Run is no longer available.".to_string())?;
        queue_notification(&transaction, &run, now_ms)?;
        enqueue_run_projection(&transaction, user_id, &run, now_ms)?;
        transaction.commit().map_err(db_error)?;
        Ok(true)
    }

    /// Return a Run to the queue after a setup failure that may succeed later,
    /// releasing its capacity before the backoff so the slot is not held by
    /// something that is not running.
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn requeue_loop_run(
        &self,
        user_id: &str,
        run_id: &str,
        worker_id: &str,
        fence: i64,
        reason_code: &str,
        attempt: i64,
        now_ms: i64,
    ) -> Result<bool, String> {
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        if !owns_claim(&transaction, run_id, worker_id, fence)? {
            transaction.commit().map_err(db_error)?;
            return Ok(false);
        }
        transaction
            .execute(
                "UPDATE loop_run_jobs SET state = 'queued', claimed_by = NULL, \
                   lease_until_ms = NULL, not_before_ms = ?3, last_reason_code = ?2, \
                   updated_at_ms = ?4 WHERE run_id = ?1",
                params![run_id, reason_code, now_ms + backoff_ms(attempt), now_ms],
            )
            .map_err(db_error)?;
        transaction
            .execute(
                "UPDATE loop_runs SET status = 'queued', version = version + 1, updated_at_ms = ?2 \
                 WHERE id = ?1 AND status = 'preparing'",
                params![run_id, now_ms],
            )
            .map_err(db_error)?;
        let run = read_run(&transaction, user_id, run_id)?
            .ok_or_else(|| "That Run is no longer available.".to_string())?;
        enqueue_run_projection(&transaction, user_id, &run, now_ms)?;
        transaction.commit().map_err(db_error)?;
        Ok(true)
    }

    /// Finish a Run that cannot proceed.
    ///
    /// `blocked` means a person can fix the cause and retry; `failed` means they
    /// cannot. Both keep whatever was already created, and both must carry a
    /// reason code, because a state somebody is expected to act on has to say
    /// what happened.
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn fail_loop_run(
        &self,
        user_id: &str,
        run_id: &str,
        worker_id: &str,
        fence: i64,
        status: RunStatus,
        reason_code: &str,
        now_ms: i64,
    ) -> Result<bool, String> {
        debug_assert!(matches!(status, RunStatus::Blocked | RunStatus::Failed));
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        if !owns_claim(&transaction, run_id, worker_id, fence)? {
            transaction.commit().map_err(db_error)?;
            return Ok(false);
        }
        transaction
            .execute(
                "UPDATE loop_run_jobs SET state = 'dead', claimed_by = NULL, lease_until_ms = NULL, \
                   last_reason_code = ?2, updated_at_ms = ?3 WHERE run_id = ?1",
                params![run_id, reason_code, now_ms],
            )
            .map_err(db_error)?;
        settle_run(
            &transaction,
            user_id,
            run_id,
            status,
            Some(reason_code),
            now_ms,
        )?;
        let run = read_run(&transaction, user_id, run_id)?
            .ok_or_else(|| "That Run is no longer available.".to_string())?;
        queue_notification(&transaction, &run, now_ms)?;
        transaction.commit().map_err(db_error)?;
        Ok(true)
    }

    /// Recover claims whose lease expired, and settle Runs whose deadline passed.
    ///
    /// Both are lazy on purpose. Exec is not running while the Mac sleeps, so the
    /// only honest model is that these facts are discovered on the next pass
    /// rather than delivered by a timer that was never allowed to fire.
    ///
    /// Returns the number of rows it changed, which is what the caller uses to
    /// decide whether to wake the workers again.
    pub(crate) fn reconcile_loop_state(&self, user_id: &str, now_ms: i64) -> Result<usize, String> {
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let mut changed = 0usize;

        // An expired lease: bump the fence so the old worker can no longer settle
        // anything, then queue the job again. Every side effect a starter performs
        // is idempotent under the Run id, so re-running is safe and proving what
        // the previous worker did is unnecessary.
        let expired: Vec<(String, i64)> = {
            let mut statement = transaction
                .prepare(
                    "SELECT j.run_id, j.attempt FROM loop_run_jobs j \
                     JOIN loop_runs r ON r.id = j.run_id \
                     WHERE j.state = 'claimed' AND j.lease_until_ms <= ?1 AND r.user_id = ?2",
                )
                .map_err(db_error)?;
            let rows = statement
                .query_map(params![now_ms, user_id], |row| {
                    Ok((row.get(0)?, row.get(1)?))
                })
                .map_err(db_error)?;
            rows.collect::<rusqlite::Result<Vec<_>>>()
                .map_err(db_error)?
        };
        for (run_id, attempt) in expired {
            changed += 1;
            if attempt >= MAX_JOB_ATTEMPTS {
                transaction
                    .execute(
                        "UPDATE loop_run_jobs SET state = 'dead', claimed_by = NULL, \
                           lease_until_ms = NULL, fence = fence + 1, \
                           last_reason_code = 'setup_attempts_exhausted', updated_at_ms = ?2 \
                         WHERE run_id = ?1",
                        params![run_id, now_ms],
                    )
                    .map_err(db_error)?;
                settle_run(
                    &transaction,
                    user_id,
                    &run_id,
                    RunStatus::Failed,
                    Some("setup_attempts_exhausted"),
                    now_ms,
                )?;
            } else {
                transaction
                    .execute(
                        "UPDATE loop_run_jobs SET state = 'queued', claimed_by = NULL, \
                           lease_until_ms = NULL, fence = fence + 1, not_before_ms = ?3, \
                           last_reason_code = 'lease_expired', updated_at_ms = ?2 \
                         WHERE run_id = ?1",
                        params![run_id, now_ms, now_ms + backoff_ms(attempt)],
                    )
                    .map_err(db_error)?;
                transaction
                    .execute(
                        "UPDATE loop_runs SET status = 'queued', version = version + 1, \
                           updated_at_ms = ?2 WHERE id = ?1 AND status = 'preparing'",
                        params![run_id, now_ms],
                    )
                    .map_err(db_error)?;
            }
        }

        // A Run whose configured limit has passed. It owns no process to stop, so
        // this is purely a settlement: release the place it was holding and tell
        // the person, while leaving the workspace and report intact.
        let overdue: Vec<String> = collect_ids(
            &transaction,
            "SELECT id FROM loop_runs WHERE user_id = ?1 AND status = 'ready' \
             AND deadline_at_ms IS NOT NULL AND deadline_at_ms <= ?2",
            params![user_id, now_ms],
        )?;
        for run_id in overdue {
            changed += 1;
            settle_run(
                &transaction,
                user_id,
                &run_id,
                RunStatus::TimeLimitExceeded,
                Some("time_limit_reached"),
                now_ms,
            )?;
            if let Some(run) = read_run(&transaction, user_id, &run_id)? {
                queue_notification(&transaction, &run, now_ms)?;
            }
        }
        transaction.commit().map_err(db_error)?;
        Ok(changed)
    }

    // -- outbox --------------------------------------------------------------

    /// Claim one projection to publish.
    ///
    /// At most one row per Loop is in flight, so two updates about one Loop can
    /// neither race nor arrive out of order at the organization's read model.
    ///
    /// Every organization this person belongs to drains here, not only the one
    /// they are looking at. Publishing is background work that owes nothing to
    /// the current screen, and filtering it by the active organization left the
    /// other organizations' changes pending until somebody happened to switch
    /// back to them.
    pub(crate) fn claim_loop_sync(
        &self,
        user_id: &str,
        worker_id: &str,
        now_ms: i64,
    ) -> Result<Option<ClaimedSync>, String> {
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        transaction
            .execute(
                "UPDATE loop_sync_outbox SET state = 'pending', claimed_by = NULL, \
                   lease_until_ms = NULL, updated_at_ms = ?1 \
                 WHERE state = 'claimed' AND lease_until_ms <= ?1",
                params![now_ms],
            )
            .map_err(db_error)?;
        let claimed: Option<(String, String, String, String, String, i64)> = transaction
            .query_row(
                "SELECT target_kind, target_id, organization_id, loop_id, payload, payload_version \
                 FROM loop_sync_outbox o \
                 WHERE o.state = 'pending' AND o.not_before_ms <= ?1 AND o.user_id = ?2 \
                   AND NOT EXISTS (SELECT 1 FROM loop_sync_outbox busy \
                                   WHERE busy.serial_key = o.serial_key AND busy.state = 'claimed') \
                 ORDER BY o.created_at_ms, o.target_id LIMIT 1",
                params![now_ms, user_id],
                |row| {
                    Ok((
                        row.get(0)?,
                        row.get(1)?,
                        row.get(2)?,
                        row.get(3)?,
                        row.get(4)?,
                        row.get(5)?,
                    ))
                },
            )
            .optional()
            .map_err(db_error)?;
        let Some((kind, target_id, organization_id, loop_id, payload, payload_version)) = claimed
        else {
            transaction.commit().map_err(db_error)?;
            return Ok(None);
        };
        transaction
            .execute(
                "UPDATE loop_sync_outbox SET state = 'claimed', claimed_by = ?3, \
                   lease_until_ms = ?4, attempt = attempt + 1, updated_at_ms = ?5 \
                 WHERE target_kind = ?1 AND target_id = ?2",
                params![kind, target_id, worker_id, now_ms + LEASE_MS, now_ms],
            )
            .map_err(db_error)?;
        transaction.commit().map_err(db_error)?;
        Ok(Some(ClaimedSync {
            target: if kind == "run" {
                SyncTarget::Run
            } else {
                SyncTarget::Loop
            },
            target_id,
            organization_id,
            loop_id,
            payload,
            payload_version,
        }))
    }

    /// Acknowledge a published projection.
    ///
    /// The delete is conditional on the version that was actually sent. If newer
    /// state was queued while the request was in flight, the row survives and is
    /// sent again, which is why an update can be superseded without being lost.
    pub(crate) fn acknowledge_loop_sync(
        &self,
        target: SyncTarget,
        target_id: &str,
        payload_version: i64,
        now_ms: i64,
    ) -> Result<(), String> {
        let connection = self.lock_connection()?;
        let deleted = connection
            .execute(
                "DELETE FROM loop_sync_outbox \
                 WHERE target_kind = ?1 AND target_id = ?2 AND payload_version = ?3",
                params![target.as_str(), target_id, payload_version],
            )
            .map_err(db_error)?;
        if deleted == 0 {
            connection
                .execute(
                    "UPDATE loop_sync_outbox SET state = 'pending', claimed_by = NULL, \
                       lease_until_ms = NULL, attempt = 0, not_before_ms = ?3, updated_at_ms = ?3 \
                     WHERE target_kind = ?1 AND target_id = ?2",
                    params![target.as_str(), target_id, now_ms],
                )
                .map_err(db_error)?;
        }
        Ok(())
    }

    /// Record a failed publish.
    ///
    /// A permanent error dead-letters immediately. Retrying a request the server
    /// has already refused twenty times over an hour helps nobody and hides the
    /// reason it failed behind a wall of attempts.
    pub(crate) fn fail_loop_sync(
        &self,
        target: SyncTarget,
        target_id: &str,
        reason_code: &str,
        retryable: bool,
        now_ms: i64,
    ) -> Result<(), String> {
        let connection = self.lock_connection()?;
        let attempt: i64 = connection
            .query_row(
                "SELECT attempt FROM loop_sync_outbox WHERE target_kind = ?1 AND target_id = ?2",
                params![target.as_str(), target_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_error)?
            .unwrap_or(0);
        if !retryable || attempt >= MAX_SYNC_ATTEMPTS {
            connection
                .execute(
                    "UPDATE loop_sync_outbox SET state = 'dead', claimed_by = NULL, \
                       lease_until_ms = NULL, last_reason_code = ?3, updated_at_ms = ?4 \
                     WHERE target_kind = ?1 AND target_id = ?2",
                    params![target.as_str(), target_id, reason_code, now_ms],
                )
                .map_err(db_error)?;
            return Ok(());
        }
        connection
            .execute(
                "UPDATE loop_sync_outbox SET state = 'pending', claimed_by = NULL, \
                   lease_until_ms = NULL, not_before_ms = ?3, last_reason_code = ?4, \
                   updated_at_ms = ?5 WHERE target_kind = ?1 AND target_id = ?2",
                params![
                    target.as_str(),
                    target_id,
                    now_ms + backoff_ms(attempt),
                    reason_code,
                    now_ms
                ],
            )
            .map_err(db_error)?;
        Ok(())
    }

    /// Return a dead-lettered projection to the queue at the person's request.
    pub(crate) fn retry_loop_sync(
        &self,
        user_id: &str,
        target: SyncTarget,
        target_id: &str,
        now_ms: i64,
    ) -> Result<(), String> {
        let connection = self.lock_connection()?;
        connection
            .execute(
                "UPDATE loop_sync_outbox SET state = 'pending', attempt = 0, not_before_ms = ?4, \
                   last_reason_code = NULL, updated_at_ms = ?4 \
                 WHERE target_kind = ?1 AND target_id = ?2 AND user_id = ?3 AND state = 'dead'",
                params![target.as_str(), target_id, user_id, now_ms],
            )
            .map_err(db_error)?;
        Ok(())
    }

    /// Take the notifications that are ready to deliver.
    ///
    /// Each row is marked attempted inside this transaction, before the caller
    /// touches the operating system. That accepts a narrow window where a crash
    /// loses a notification, and refuses the alternative where a restart
    /// delivers the same one again and again. The durable attention in the app
    /// does not depend on this at all, so what is lost is a banner, not a fact.
    pub(crate) fn claim_loop_notifications(
        &self,
        user_id: &str,
        now_ms: i64,
    ) -> Result<Vec<RunNotice>, String> {
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let notices: Vec<RunNotice> = {
            let mut statement = transaction
                .prepare(
                    "SELECT e.run_id, e.run_version, r.loop_id, r.organization_id, \
                            r.repository_id, r.snapshot_name, r.status \
                     FROM loop_notification_effects e \
                     JOIN loop_runs r ON r.id = e.run_id \
                     WHERE e.state = 'pending' AND e.available_at_ms <= ?1 AND r.user_id = ?2 \
                     ORDER BY e.available_at_ms LIMIT 20",
                )
                .map_err(db_error)?;
            let rows = statement
                .query_map(params![now_ms, user_id], |row| {
                    let status: String = row.get(6)?;
                    Ok(RunNotice {
                        run_id: row.get(0)?,
                        run_version: row.get(1)?,
                        loop_id: row.get(2)?,
                        organization_id: row.get(3)?,
                        project_id: row.get(4)?,
                        loop_name: row.get(5)?,
                        status: RunStatus::parse(&status).unwrap_or(RunStatus::Ready),
                    })
                })
                .map_err(db_error)?;
            rows.collect::<rusqlite::Result<Vec<_>>>()
                .map_err(db_error)?
        };
        for notice in &notices {
            transaction
                .execute(
                    "UPDATE loop_notification_effects SET state = 'attempted', \
                       attempted_at_ms = ?3 WHERE run_id = ?1 AND run_version = ?2",
                    params![notice.run_id, notice.run_version, now_ms],
                )
                .map_err(db_error)?;
        }
        transaction.commit().map_err(db_error)?;
        Ok(notices)
    }

    /// The derived facts a Loop screen shows beside the definition.
    ///
    /// Gathered in one call so the index cannot issue a query per row, and so two
    /// screens cannot disagree about what "latest" means.
    pub(crate) fn loop_view_details(&self, loop_id: &str) -> Result<LoopViewDetails, String> {
        let connection = self.lock_connection()?;
        let project_name: String = connection
            .query_row(
                "SELECT p.name FROM loops l JOIN repositories p ON p.id = l.repository_id \
                 WHERE l.id = ?1",
                params![loop_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_error)?
            .unwrap_or_default();
        let latest_run = connection
            .query_row(
                &format!(
                    "SELECT {RUN_COLUMNS} FROM loop_runs WHERE loop_id = ?1 \
                     ORDER BY created_at_ms DESC, id DESC LIMIT 1"
                ),
                params![loop_id],
                run_from_row,
            )
            .optional()
            .map_err(db_error)?;
        let latest_decision = connection
            .query_row(
                "SELECT decided_at_ms, occurrence_ms, decision, reason_code \
                 FROM loop_admission_decisions WHERE loop_id = ?1 \
                 ORDER BY decided_at_ms DESC, id DESC LIMIT 1",
                params![loop_id],
                |row| {
                    Ok(AdmissionDecision {
                        decided_at_ms: row.get(0)?,
                        occurrence_ms: row.get(1)?,
                        decision: row.get(2)?,
                        reason_code: row.get(3)?,
                    })
                },
            )
            .optional()
            .map_err(db_error)?;
        // Publishing state, which never affects execution: a Loop whose team copy
        // is stuck is still running perfectly well.
        let dead: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM loop_sync_outbox WHERE loop_id = ?1 AND state = 'dead'",
                params![loop_id],
                |row| row.get(0),
            )
            .map_err(db_error)?;
        let pending: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM loop_sync_outbox WHERE loop_id = ?1 AND state <> 'dead'",
                params![loop_id],
                |row| row.get(0),
            )
            .map_err(db_error)?;
        Ok(LoopViewDetails {
            project_name,
            latest_run,
            latest_decision,
            sync: if dead > 0 {
                SyncHealth::Dead
            } else if pending > 0 {
                SyncHealth::Pending
            } else {
                SyncHealth::Clear
            },
        })
    }

    /// The same derived facts, for every Loop in one organization, in a fixed
    /// number of queries.
    ///
    /// The index used to resolve each Loop on its own, which is five queries
    /// per row: a hundred Loops meant five hundred serialized SQLite round
    /// trips every time anything changed, and Loops refresh on every Run event.
    /// Four grouped queries answer the same question at any size.
    pub(crate) fn loop_index_details(
        &self,
        user_id: &str,
        organization_id: &str,
    ) -> Result<std::collections::HashMap<String, LoopViewDetails>, String> {
        use std::collections::HashMap;
        let connection = self.lock_connection()?;
        let mut details: HashMap<String, LoopViewDetails> = HashMap::new();

        {
            let mut statement = connection
                .prepare(
                    "SELECT l.id, p.name FROM loops l \
                     JOIN repositories p ON p.id = l.repository_id \
                     WHERE l.user_id = ?1 AND l.organization_id = ?2 \
                       AND l.deleted_at_ms IS NULL",
                )
                .map_err(db_error)?;
            let rows = statement
                .query_map(params![user_id, organization_id], |row| {
                    Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
                })
                .map_err(db_error)?;
            for row in rows {
                let (loop_id, project_name) = row.map_err(db_error)?;
                details.entry(loop_id).or_default().project_name = project_name;
            }
        }

        {
            let mut statement = connection
                .prepare(&format!(
                    "SELECT {} FROM ( \
                       SELECT r.*, ROW_NUMBER() OVER ( \
                         PARTITION BY r.loop_id ORDER BY r.created_at_ms DESC, r.id DESC) AS rank \
                       FROM loop_runs r \
                       WHERE r.user_id = ?1 AND r.organization_id = ?2 \
                     ) r WHERE r.rank = 1",
                    qualified_run_columns("r"),
                ))
                .map_err(db_error)?;
            let rows = statement
                .query_map(params![user_id, organization_id], run_from_row)
                .map_err(db_error)?;
            for row in rows {
                let run = row.map_err(db_error)?;
                let loop_id = run.loop_id.clone();
                details.entry(loop_id).or_default().latest_run = Some(run);
            }
        }

        {
            let mut statement = connection
                .prepare(
                    "SELECT loop_id, decided_at_ms, occurrence_ms, decision, reason_code FROM ( \
                       SELECT d.*, ROW_NUMBER() OVER ( \
                         PARTITION BY d.loop_id ORDER BY d.decided_at_ms DESC, d.id DESC) AS rank \
                       FROM loop_admission_decisions d \
                       JOIN loops l ON l.id = d.loop_id \
                       WHERE l.user_id = ?1 AND l.organization_id = ?2 \
                         AND l.deleted_at_ms IS NULL \
                     ) WHERE rank = 1",
                )
                .map_err(db_error)?;
            let rows = statement
                .query_map(params![user_id, organization_id], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        AdmissionDecision {
                            decided_at_ms: row.get(1)?,
                            occurrence_ms: row.get(2)?,
                            decision: row.get(3)?,
                            reason_code: row.get(4)?,
                        },
                    ))
                })
                .map_err(db_error)?;
            for row in rows {
                let (loop_id, decision) = row.map_err(db_error)?;
                details.entry(loop_id).or_default().latest_decision = Some(decision);
            }
        }

        {
            let mut statement = connection
                .prepare(
                    "SELECT loop_id, SUM(state = 'dead'), SUM(state <> 'dead') \
                     FROM loop_sync_outbox \
                     WHERE user_id = ?1 AND organization_id = ?2 GROUP BY loop_id",
                )
                .map_err(db_error)?;
            let rows = statement
                .query_map(params![user_id, organization_id], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, i64>(1)?,
                        row.get::<_, i64>(2)?,
                    ))
                })
                .map_err(db_error)?;
            for row in rows {
                let (loop_id, dead, pending) = row.map_err(db_error)?;
                let entry = details.entry(loop_id).or_default();
                entry.sync = if dead > 0 {
                    SyncHealth::Dead
                } else if pending > 0 {
                    SyncHealth::Pending
                } else {
                    SyncHealth::Clear
                };
            }
        }

        Ok(details)
    }

    /// Where to look at a Run.
    pub(crate) fn loop_run_location(
        &self,
        user_id: &str,
        run_id: &str,
    ) -> Result<RunLocation, String> {
        let connection = self.lock_connection()?;
        // Scoped by user, so a run id from another account resolves to nothing
        // rather than to somebody else's workspace.
        let owned: bool = connection
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM loop_runs WHERE id = ?1 AND user_id = ?2)",
                params![run_id, user_id],
                |row| row.get(0),
            )
            .map_err(db_error)?;
        if !owned {
            return Err("That Run is no longer available.".to_string());
        }
        // Only a provisioned workspace is offered. A reservation that never
        // became a worktree would send a person to a thread that does not exist.
        //
        // The workspace belongs to the Loop, so an older Run opens the same
        // directory its successors use. That is the honest destination: it is
        // where that Run worked, and it still exists, which a directory per Run
        // would not after retention.
        let thread_id: Option<String> = connection
            .query_row(
                "SELECT w.thread_id FROM loop_workspaces w \
                 JOIN threads t ON t.id = w.thread_id AND t.deleted_at IS NULL \
                 WHERE w.loop_id = (SELECT loop_id FROM loop_runs WHERE id = ?1) \
                   AND w.state = 'provisioned'",
                params![run_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_error)?;
        let has_report: bool = connection
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM loop_run_reports WHERE run_id = ?1)",
                params![run_id],
                |row| row.get(0),
            )
            .map_err(db_error)?;
        Ok(RunLocation {
            run_id: run_id.to_string(),
            thread_id,
            report_available: has_report,
        })
    }

    /// Where a Run's report can be read from on this Mac.
    ///
    /// Two roots can hold it, and they are tried in that order. The Run's own
    /// worktree has it the moment the Run is ready, before anything is committed.
    /// The Project checkout has it once somebody has committed the report and
    /// this Mac has pulled that commit, which is how a teammate reads a report
    /// produced on a different machine.
    ///
    /// Returning both roots rather than one resolved path keeps the filesystem
    /// decision here and the file reading in the caller, which is what lets the
    /// command tell the difference between "not written" and "not pulled yet".
    ///
    /// Authorization is one joined question, not three. Checking that this
    /// person owns the Project, and separately that they own the Run, both pass
    /// for a request that pairs one person's Project with another of their Runs
    /// from an unrelated Loop. The chain person -> Project -> Loop -> Run has to
    /// hold as a whole, or there is no report to point at.
    pub(crate) fn loop_report_sources(
        &self,
        user_id: &str,
        organization_id: &str,
        project_id: &str,
        loop_id: &str,
        run_id: &str,
    ) -> Result<ReportSources, String> {
        let connection = self.lock_connection()?;
        // The chain has to hold as a whole before any path is resolved. A
        // Project row that exists is not evidence that it owns this Loop, a Run
        // that exists is not evidence that it belongs to either, and all three
        // belonging to this person is not evidence they are in the workspace
        // that owns them.
        let chain_holds: bool = connection
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM loop_runs r \
                   JOIN loops l ON l.id = r.loop_id AND l.user_id = r.user_id \
                 WHERE r.id = ?1 AND r.user_id = ?2 AND r.loop_id = ?3 \
                   AND r.repository_id = ?4 AND l.repository_id = ?4 \
                   AND l.organization_id = ?5)",
                params![run_id, user_id, loop_id, project_id, organization_id],
                |row| row.get(0),
            )
            .map_err(db_error)?;
        if !chain_holds {
            // Saying this once, without distinguishing which link is wrong,
            // keeps the command from being a probe for what exists.
            return Err("That report is no longer available.".to_string());
        }
        let project_path: Option<String> = connection
            .query_row(
                "SELECT path FROM repositories \
                 WHERE id = ?1 AND user_id = ?2 AND deleted_at IS NULL",
                params![project_id, user_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_error)?;
        // The worktree is offered only for a Run this Mac actually owns and
        // provisioned; a run id from another account resolves to nothing.
        //
        // And only for the Run that used it last. The Loop's Runs share one
        // directory, so an older Run's report is no longer the file in it -
        // reading the path would show the wrong Run's report, which is worse
        // than reading the commit.
        let worktree_path: Option<String> = connection
            .query_row(
                "SELECT t.worktree_path FROM loop_workspaces w \
                 JOIN loop_runs r ON r.id = w.last_run_id \
                 JOIN threads t ON t.id = w.thread_id AND t.deleted_at IS NULL \
                 WHERE w.last_run_id = ?1 AND r.user_id = ?2 AND r.loop_id = ?3 \
                   AND w.state = 'provisioned'",
                params![run_id, user_id, loop_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_error)?;
        // The commit is the copy that survives the workspace. Once the report
        // is committed on the Run's branch it lives in the repository's object
        // store, so it stays readable after the worktree has been reclaimed and
        // before anybody has merged or pulled anything.
        let committed: Option<String> = connection
            .query_row(
                "SELECT commit_sha FROM loop_run_reports WHERE run_id = ?1",
                params![run_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_error)?
            .flatten();
        Ok(ReportSources {
            worktree_path,
            project_path,
            commit_sha: committed.filter(|sha| {
                sha.len() == 40 && sha.chars().all(|character| character.is_ascii_hexdigit())
            }),
        })
    }

    /// Run-backed workspaces a person can actually enter, for the Project tree.
    ///
    /// Bounded on purpose: every Run that is still going, plus the three most
    /// recent finished ones per Project. A Loop that has run nightly for a year
    /// must not put 365 leaves in somebody's sidebar, and a Run with no
    /// provisioned workspace must not appear as a workspace that cannot be
    /// opened. Loops and full history live on the Loops pages, which is where a
    /// person goes to look for them.
    pub(crate) fn list_loop_workspaces(
        &self,
        user_id: &str,
        organization_id: &str,
    ) -> Result<Vec<LoopWorkspaceEntry>, String> {
        let connection = self.lock_connection()?;
        // The ranking is the database's job. Loading every workspace this
        // account ever provisioned and keeping three of them in Rust means a
        // year of nightly Runs is read, allocated, and discarded on every
        // sidebar refresh.
        let mut statement = connection
            .prepare(
                "WITH visible AS ( \
                   SELECT w.thread_id AS thread_id, r.id AS run_id, r.loop_id AS loop_id, \
                          r.repository_id AS project_id, r.snapshot_name AS loop_name, \
                          r.status AS status, r.updated_at_ms AS updated_at_ms, \
                          (r.status IN ('failed', 'time_limit_exceeded', 'stopped')) AS finished \
                   FROM loop_workspaces w \
                   JOIN loop_runs r ON r.id = w.last_run_id \
                   JOIN threads t ON t.id = w.thread_id AND t.deleted_at IS NULL \
                   WHERE r.user_id = ?1 AND r.organization_id = ?2 AND w.state = 'provisioned' \
                 ), ranked AS ( \
                   SELECT visible.*, \
                          ROW_NUMBER() OVER ( \
                            PARTITION BY project_id, finished \
                            ORDER BY updated_at_ms DESC, run_id DESC) AS rank \
                   FROM visible \
                 ) \
                 SELECT thread_id, run_id, loop_id, project_id, loop_name, status \
                 FROM ranked WHERE finished = 0 OR rank <= ?3 \
                 ORDER BY project_id, updated_at_ms DESC, run_id DESC",
            )
            .map_err(db_error)?;
        let rows = statement
            .query_map(
                params![
                    user_id,
                    organization_id,
                    TERMINAL_WORKSPACES_PER_PROJECT as i64
                ],
                |row| {
                    let status: String = row.get(5)?;
                    Ok(LoopWorkspaceEntry {
                        thread_id: row.get(0)?,
                        run_id: row.get(1)?,
                        loop_id: row.get(2)?,
                        project_id: row.get(3)?,
                        loop_name: row.get(4)?,
                        status: RunStatus::parse(&status).unwrap_or(RunStatus::Stopped),
                    })
                },
            )
            .map_err(db_error)?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(db_error)
    }

    /// Which workspace a Loop belongs to, for the scope guard.
    ///
    /// `None` covers every reason equally - not this person's, deleted, never
    /// existed - so a command cannot be used to find out what exists elsewhere.
    pub(crate) fn loop_organization(
        &self,
        user_id: &str,
        loop_id: &str,
    ) -> Result<Option<String>, String> {
        let connection = self.lock_connection()?;
        connection
            .query_row(
                "SELECT organization_id FROM loops \
                 WHERE id = ?1 AND user_id = ?2 AND deleted_at_ms IS NULL",
                params![loop_id, user_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_error)
    }

    /// Which workspace a Run belongs to, for the scope guard.
    pub(crate) fn run_organization(
        &self,
        user_id: &str,
        run_id: &str,
    ) -> Result<Option<String>, String> {
        let connection = self.lock_connection()?;
        connection
            .query_row(
                "SELECT r.organization_id FROM loop_runs r \
                 JOIN loops l ON l.id = r.loop_id \
                 WHERE r.id = ?1 AND r.user_id = ?2",
                params![run_id, user_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_error)
    }

    /// How much work is waiting, how much is executing, and how long the oldest
    /// has been waiting.
    ///
    /// Waiting and executing are reported separately because they mean opposite
    /// things about health: work executing is Exec doing its job, and work
    /// waiting behind a Project already at its limit is correct behaviour, not
    /// a fault. Only waiting that nothing explains is a problem, which is why
    /// `projects_at_capacity` is here to explain it.
    pub(crate) fn loop_queue_depths(
        &self,
        user_id: &str,
        now_ms: i64,
    ) -> Result<QueueDepths, String> {
        let connection = self.lock_connection()?;
        let waiting = host_waiting(&connection, user_id)?;
        let executing = host_executing(&connection, user_id, now_ms)?;
        let projects_at_capacity: i64 = connection
            .query_row(
                &format!(
                    "SELECT COUNT(*) FROM ( \
                       SELECT repository_id FROM loop_runs outer_runs \
                       WHERE user_id = ?2 AND {WAITING_PREDICATE} \
                       GROUP BY repository_id \
                       HAVING (SELECT COUNT(*) FROM loop_runs \
                               WHERE loop_runs.repository_id = outer_runs.repository_id \
                                 AND {EXECUTING_PREDICATE}) >= ?3)"
                ),
                params![now_ms, user_id, PROJECT_EXECUTION_LIMIT],
                |row| row.get(0),
            )
            .map_err(db_error)?;
        let oldest_waiting_at_ms: Option<i64> = connection
            .query_row(
                &format!(
                    "SELECT MIN(created_at_ms) FROM loop_runs \
                     WHERE user_id = ?1 AND {WAITING_PREDICATE}"
                ),
                params![user_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_error)?
            .flatten();
        let outbox: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM loop_sync_outbox \
                 WHERE user_id = ?1 AND state IN ('pending', 'claimed')",
                params![user_id],
                |row| row.get(0),
            )
            .map_err(db_error)?;
        Ok(QueueDepths {
            waiting,
            executing,
            projects_at_capacity,
            oldest_waiting_at_ms,
            outbox,
        })
    }

    /// Which of these Run ids still exist.
    ///
    /// Used to decide whether a report pin has anything behind it. The rows are
    /// the authority, so this answers about rows and the caller treats an
    /// unanswerable question as "keep it".
    pub(crate) fn existing_loop_runs(
        &self,
        user_id: &str,
        run_ids: &[String],
    ) -> Result<std::collections::HashSet<String>, String> {
        if run_ids.is_empty() {
            return Ok(std::collections::HashSet::new());
        }
        let connection = self.lock_connection()?;
        let placeholders = vec!["?"; run_ids.len()].join(",");
        let mut statement = connection
            .prepare(&format!(
                "SELECT id FROM loop_runs WHERE user_id = ?1 AND id IN ({placeholders})"
            ))
            .map_err(db_error)?;
        let mut values: Vec<&dyn rusqlite::ToSql> = Vec::with_capacity(run_ids.len() + 1);
        values.push(&user_id);
        for id in run_ids {
            values.push(id);
        }
        let rows = statement
            .query_map(values.as_slice(), |row| row.get::<_, String>(0))
            .map_err(db_error)?;
        rows.collect::<rusqlite::Result<std::collections::HashSet<_>>>()
            .map_err(db_error)
    }

    /// Reservations that were never followed by a worktree.
    ///
    /// The row is written before Git runs, so a preparation that fails in
    /// between leaves a record pointing at a directory that was never created.
    /// Nothing on disk is at stake and nothing can be recovered from it, so
    /// this is not retention: it is a record that was never true. The caller
    /// still confirms the path is absent before forgetting it, because a
    /// `reserved` row is also what a workspace looks like a few milliseconds
    /// before it becomes real.
    pub(crate) fn unbacked_loop_reservations(
        &self,
        user_id: &str,
        settled_before_ms: i64,
    ) -> Result<Vec<ReclaimableWorkspace>, String> {
        let connection = self.lock_connection()?;
        let mut statement = connection
            .prepare(
                "SELECT w.loop_id, w.last_run_id, w.thread_id, t.worktree_path, p.path, \
                        w.branch_name, NULL \
                 FROM loop_workspaces w \
                 JOIN loop_runs r ON r.id = w.last_run_id \
                 JOIN threads t ON t.id = w.thread_id AND t.deleted_at IS NULL \
                 JOIN repositories p ON p.id = r.repository_id AND p.deleted_at IS NULL \
                 WHERE r.user_id = ?1 AND w.state = 'reserved' \
                   AND r.status IN ('failed', 'time_limit_exceeded', 'stopped', 'blocked') \
                   AND w.updated_at_ms <= ?2 \
                 ORDER BY w.updated_at_ms ASC LIMIT 50",
            )
            .map_err(db_error)?;
        let rows = statement
            .query_map(params![user_id, settled_before_ms], |row| {
                Ok(ReclaimableWorkspace {
                    loop_id: row.get(0)?,
                    run_id: row.get(1)?,
                    thread_id: row.get(2)?,
                    worktree_path: row.get(3)?,
                    repository_path: row.get(4)?,
                    branch_name: row.get(5)?,
                    report_commit_sha: row.get(6)?,
                })
            })
            .map_err(db_error)?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(db_error)
    }

    /// Workspaces whose disk can be given back.
    ///
    /// Selection is the whole retention policy, expressed once in SQL so the
    /// reaper cannot apply a different rule than the one written down: a Loop
    /// whose last Run has stopped changing on its own, a workspace that was
    /// actually provisioned, and either a deleted Loop, an age past the
    /// retention window, or a Project that already keeps enough newer ones.
    /// Whether it is *safe* to remove - uncommitted work, an uncommitted
    /// report - is a filesystem question and stays with the caller, which is
    /// why this returns candidates rather than orders.
    ///
    /// `blocked` is included, but only on age. A blocked Run is waiting for a
    /// person and its workspace is the evidence they will want, so it is never
    /// evicted merely because newer Runs exist. After the retention window a
    /// person has had a fortnight of prompts about it, and the report is in Git
    /// either way.
    ///
    /// Crossing organizations on purpose: reclaiming disk is not a thing the
    /// current selection should change.
    pub(crate) fn reclaimable_loop_workspaces(
        &self,
        user_id: &str,
        retention_ms: i64,
        keep_per_project: i64,
        now_ms: i64,
    ) -> Result<Vec<ReclaimableWorkspace>, String> {
        let connection = self.lock_connection()?;
        let mut statement = connection
            .prepare(
                "WITH finished AS ( \
                   SELECT w.loop_id AS loop_id, w.last_run_id AS run_id, \
                          w.thread_id AS thread_id, \
                          t.worktree_path AS worktree_path, p.path AS repository_path, \
                          rep.commit_sha AS commit_sha, r.status AS status, \
                          w.branch_name AS branch_name, \
                          (l.deleted_at_ms IS NOT NULL) AS abandoned, \
                          COALESCE(r.terminal_at_ms, r.updated_at_ms) AS finished_at_ms, \
                          ROW_NUMBER() OVER ( \
                            PARTITION BY r.repository_id \
                            ORDER BY COALESCE(r.terminal_at_ms, r.updated_at_ms) DESC, \
                                     r.id DESC) AS recency \
                   FROM loop_workspaces w \
                   JOIN loop_runs r ON r.id = w.last_run_id \
                   JOIN loops l ON l.id = w.loop_id \
                   JOIN threads t ON t.id = w.thread_id AND t.deleted_at IS NULL \
                   JOIN repositories p ON p.id = r.repository_id AND p.deleted_at IS NULL \
                   LEFT JOIN loop_run_reports rep ON rep.run_id = r.id \
                   WHERE r.user_id = ?1 AND w.state = 'provisioned' \
                     AND r.status IN ('failed', 'time_limit_exceeded', 'stopped', 'blocked') \
                 ) \
                 SELECT loop_id, run_id, thread_id, worktree_path, repository_path, \
                        branch_name, commit_sha \
                 FROM finished \
                 WHERE abandoned \
                    OR finished_at_ms <= ?2 \
                    OR (recency > ?3 AND status NOT IN ('blocked')) \
                 ORDER BY finished_at_ms ASC LIMIT 50",
            )
            .map_err(db_error)?;
        let rows = statement
            .query_map(
                params![user_id, now_ms - retention_ms, keep_per_project.max(1)],
                |row| {
                    Ok(ReclaimableWorkspace {
                        loop_id: row.get(0)?,
                        run_id: row.get(1)?,
                        thread_id: row.get(2)?,
                        worktree_path: row.get(3)?,
                        repository_path: row.get(4)?,
                        branch_name: row.get(5)?,
                        report_commit_sha: row.get(6)?,
                    })
                },
            )
            .map_err(db_error)?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(db_error)
    }

    /// Record that Exec was doing background work at this moment, and return
    /// the moment it last was.
    ///
    /// One row, one write per pass. The previous value is what makes downtime
    /// answerable: a schedule cannot fire while Exec is not running, and this is
    /// the only durable evidence of when that was true. A monotonic clock
    /// cannot substitute - it starts again with every process and knows nothing
    /// about the hours before it.
    pub(crate) fn observe_loop_availability(
        &self,
        user_id: &str,
        now_ms: i64,
    ) -> Result<Option<i64>, String> {
        let connection = self.lock_connection()?;
        let previous: Option<i64> = connection
            .query_row(
                "SELECT observed_at_ms FROM loop_availability WHERE user_id = ?1",
                params![user_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_error)?;
        connection
            .execute(
                "INSERT INTO loop_availability(user_id, observed_at_ms) VALUES(?1, ?2) \
                 ON CONFLICT(user_id) DO UPDATE SET observed_at_ms = ?2 \
                 WHERE observed_at_ms < ?2",
                params![user_id, now_ms],
            )
            .map_err(db_error)?;
        Ok(previous)
    }

    /// Forget a workspace that is no longer on disk.
    ///
    /// The Thread row is the owner of the directory, so it is marked deleted in
    /// the same transaction as the workspace row is removed: a Thread pointing
    /// at a directory that no longer exists is an entry in somebody's Project
    /// tree that opens nothing.
    pub(crate) fn forget_loop_workspace(
        &self,
        user_id: &str,
        loop_id: &str,
        now_ms: i64,
    ) -> Result<(), String> {
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let thread_id: Option<String> = transaction
            .query_row(
                "SELECT w.thread_id FROM loop_workspaces w \
                 JOIN loops l ON l.id = w.loop_id \
                 WHERE w.loop_id = ?1 AND l.user_id = ?2",
                params![loop_id, user_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_error)?;
        let Some(thread_id) = thread_id else {
            transaction.commit().map_err(db_error)?;
            return Ok(());
        };
        transaction
            .execute(
                "UPDATE threads SET deleted_at = ?3, updated_at = ?3 \
                 WHERE id = ?1 AND user_id = ?2",
                params![thread_id, user_id, now_ms / 1000],
            )
            .map_err(db_error)?;
        transaction
            .execute(
                "DELETE FROM loop_workspaces WHERE loop_id = ?1",
                params![loop_id],
            )
            .map_err(db_error)?;
        transaction.commit().map_err(db_error)?;
        Ok(())
    }

    /// Every workspace this account has Loops in.
    ///
    /// Needed because reconciling an inbox is per workspace, and the answer
    /// "nothing is open here" is only correct if it is actually given: a
    /// workspace that is never reconciled keeps its last alert forever.
    pub(crate) fn loop_organizations(&self, user_id: &str) -> Result<Vec<String>, String> {
        let connection = self.lock_connection()?;
        let mut statement = connection
            .prepare("SELECT DISTINCT organization_id FROM loops WHERE user_id = ?1 LIMIT 100")
            .map_err(db_error)?;
        let rows = statement
            .query_map(params![user_id], |row| row.get::<_, String>(0))
            .map_err(db_error)?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(db_error)
    }

    /// Every Loop condition currently open for this account, in every
    /// workspace.
    ///
    /// The condition source for the inbox: a Run that is blocked, failed, or
    /// out of time, whose Loop still exists and which nobody has acknowledged.
    /// Deliberately unfiltered by workspace, because background work crosses
    /// organizations and a Run does not stop needing a person when its owner
    /// switches workspace.
    ///
    /// Because this states what is open *now*, retrying a Run, acknowledging
    /// it, or deleting its Loop closes its notification without any of them
    /// having to remember to.
    pub(crate) fn open_loop_conditions(
        &self,
        user_id: &str,
    ) -> Result<Vec<OpenLoopCondition>, String> {
        let connection = self.lock_connection()?;
        let mut statement = connection
            .prepare(
                "SELECT r.organization_id, r.id, r.loop_id, r.repository_id, r.snapshot_name, \
                        r.status, r.reason_code, \
                        COALESCE(r.terminal_at_ms, r.updated_at_ms) \
                 FROM loop_runs r \
                 JOIN loops l ON l.id = r.loop_id AND l.deleted_at_ms IS NULL \
                 WHERE r.user_id = ?1 \
                   AND r.status IN ('blocked', 'failed', 'time_limit_exceeded') \
                   AND r.attention_ack_at_ms IS NULL \
                 ORDER BY r.updated_at_ms DESC, r.id DESC LIMIT 200",
            )
            .map_err(db_error)?;
        let rows = statement
            .query_map(params![user_id], |row| {
                Ok(OpenLoopCondition {
                    organization_id: row.get(0)?,
                    run_id: row.get(1)?,
                    loop_id: row.get(2)?,
                    project_id: row.get(3)?,
                    loop_name: row.get(4)?,
                    status: RunStatus::parse(&row.get::<_, String>(5)?)
                        .unwrap_or(RunStatus::Blocked),
                    reason_code: row.get(6)?,
                    occurred_at_ms: row.get(7)?,
                })
            })
            .map_err(db_error)?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(db_error)
    }

    pub(crate) fn acknowledge_loop_attention(
        &self,
        user_id: &str,
        run_id: &str,
        now_ms: i64,
    ) -> Result<(), String> {
        let connection = self.lock_connection()?;
        connection
            .execute(
                "UPDATE loop_runs SET attention_ack_at_ms = ?3 \
                 WHERE id = ?1 AND user_id = ?2 AND attention_ack_at_ms IS NULL \
                   AND status IN ('blocked', 'failed', 'time_limit_exceeded')",
                params![run_id, user_id, now_ms],
            )
            .map_err(db_error)?;
        Ok(())
    }
}

/// The Run columns, qualified for a query that joins another table.
fn qualified_run_columns(alias: &str) -> String {
    RUN_COLUMNS
        .split(", ")
        .map(|column| format!("{alias}.{}", column.trim()))
        .collect::<Vec<_>>()
        .join(", ")
}

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

/// The derived facts a Loop screen shows beside its definition.
#[derive(Debug, Clone)]
pub(crate) struct LoopViewDetails {
    pub project_name: String,
    pub latest_run: Option<RunRecord>,
    pub latest_decision: Option<AdmissionDecision>,
    pub sync: SyncHealth,
}

impl Default for LoopViewDetails {
    fn default() -> Self {
        Self {
            project_name: String::new(),
            latest_run: None,
            latest_decision: None,
            sync: SyncHealth::Clear,
        }
    }
}

/// One recorded answer to "why did this run, or not".
#[derive(Debug, Clone)]
pub(crate) struct AdmissionDecision {
    pub decided_at_ms: i64,
    pub occurrence_ms: Option<i64>,
    pub decision: String,
    pub reason_code: String,
}

/// How a Loop's organization copy is doing. Never affects execution.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum SyncHealth {
    Clear,
    Pending,
    Dead,
}

/// Where to look at a Run. Identities only: never a path.
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RunLocation {
    pub run_id: String,
    pub thread_id: Option<String>,
    pub report_available: bool,
}

/// How much Loop work is outstanding on this Mac.
#[derive(Debug, Clone, Copy)]
pub(crate) struct QueueDepths {
    /// Runs admitted and waiting for an execution slot.
    pub waiting: i64,
    /// Runs whose workspace is being prepared or is prepared and live.
    pub executing: i64,
    /// Projects with waiting Runs that are already at their execution limit.
    /// Waiting behind this is correct behavior, not a fault.
    pub projects_at_capacity: i64,
    pub oldest_waiting_at_ms: Option<i64>,
    pub outbox: i64,
}

/// The identity of a Loop's workspace, as the database holds it.
///
/// The first Run of a Loop proposes it and every later Run is told it.
#[derive(Debug, Clone)]
pub(crate) struct WorkspaceIdentity {
    pub thread_id: String,
    pub branch_name: String,
}

/// One Loop's workspace that may be given back to the disk.
#[derive(Debug, Clone)]
pub(crate) struct ReclaimableWorkspace {
    pub loop_id: String,
    /// The Run that used the workspace last. Retention is decided about it, and
    /// its report is the one the directory still holds.
    pub run_id: String,
    #[allow(dead_code)]
    pub thread_id: String,
    pub worktree_path: String,
    pub repository_path: String,
    /// The Run's branch. Reclaiming the directory may remove it, but only once
    /// the report commit is pinned somewhere the branch is not.
    pub branch_name: String,
    /// Absent means the report was never committed, and the workspace holds
    /// the only copy of it.
    pub report_commit_sha: Option<String>,
}

/// One Run-backed workspace, as the Project tree needs it.
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LoopWorkspaceEntry {
    pub thread_id: String,
    pub run_id: String,
    pub loop_id: String,
    pub project_id: String,
    pub loop_name: String,
    pub status: RunStatus,
}

/// The roots that may hold one Run's report on this Mac.
#[derive(Debug, Clone)]
pub(crate) struct ReportSources {
    /// The Run's own worktree, when this Mac produced the Run.
    pub worktree_path: Option<String>,
    /// The Project checkout, which has the report once it is committed and
    /// pulled. This is the only source a teammate has.
    pub project_path: Option<String>,
    /// The commit on the Run's branch that carries the report, when there is
    /// one. Validated to be a plain object name here so no caller has to treat
    /// it as untrusted text on a command line.
    pub commit_sha: Option<String>,
}

/// One thing worth telling the person about, once.
#[derive(Debug, Clone)]
pub(crate) struct RunNotice {
    pub run_id: String,
    pub run_version: i64,
    pub loop_id: String,
    pub organization_id: String,
    pub project_id: String,
    pub loop_name: String,
    pub status: RunStatus,
}

/// One Loop condition that is open right now.
///
/// Carries the workspace it belongs to, because the inbox is per workspace and
/// this crosses them.
#[derive(Debug, Clone)]
pub(crate) struct OpenLoopCondition {
    pub organization_id: String,
    pub run_id: String,
    pub loop_id: String,
    pub project_id: String,
    pub loop_name: String,
    pub status: RunStatus,
    pub reason_code: Option<String>,
    pub occurred_at_ms: i64,
}

/// Where a Run's report was written, relative to Exec's managed report root.
#[derive(Debug, Clone)]
pub(crate) struct ReportRecord {
    pub relative_path: String,
    pub byte_length: i64,
    pub sha256: String,
    /// The commit that carries this report on the Run's branch, when it was
    /// committed. Absent means the report exists only as a file in a workspace,
    /// which is what stops that workspace from ever being reclaimed.
    pub commit_sha: Option<String>,
}

/// The Thread id a Loop's workspace is reserved under, when it has none yet.
///
/// Derived from the Loop id so a retry after a crash addresses the same
/// workspace without having to infer ownership from a directory name, and so
/// every Run of the Loop arrives at the same one. Only a proposal: the
/// reservation row is written first and is the authority, because a Loop whose
/// workspace predates this naming keeps the directory it already has.
pub(crate) fn loop_workspace_thread_id(loop_id: &str) -> String {
    format!("loop-{loop_id}")
}

/// Exponential backoff with a ceiling. Deterministic; the caller adds jitter, so
/// this stays testable.
pub(crate) fn backoff_ms(attempt: i64) -> i64 {
    let exponent = attempt.clamp(0, 16) as u32;
    (1_000i64)
        .saturating_mul(2i64.saturating_pow(exponent))
        .min(MAX_BACKOFF_MS)
}

fn read_loop(
    connection: &Connection,
    user_id: &str,
    loop_id: &str,
) -> Result<Option<LoopRecord>, String> {
    connection
        .query_row(
            &format!(
                "SELECT {LOOP_COLUMNS} FROM loops \
                 WHERE id = ?1 AND user_id = ?2 AND deleted_at_ms IS NULL"
            ),
            params![loop_id, user_id],
            loop_from_row,
        )
        .optional()
        .map_err(db_error)
}

fn read_loop_including_deleted(
    connection: &Connection,
    user_id: &str,
    loop_id: &str,
) -> Result<Option<LoopRecord>, String> {
    connection
        .query_row(
            &format!("SELECT {LOOP_COLUMNS} FROM loops WHERE id = ?1 AND user_id = ?2"),
            params![loop_id, user_id],
            loop_from_row,
        )
        .optional()
        .map_err(db_error)
}

fn read_run(
    connection: &Connection,
    user_id: &str,
    run_id: &str,
) -> Result<Option<RunRecord>, String> {
    connection
        .query_row(
            &format!("SELECT {RUN_COLUMNS} FROM loop_runs WHERE id = ?1 AND user_id = ?2"),
            params![run_id, user_id],
            run_from_row,
        )
        .optional()
        .map_err(db_error)
}

fn collect_ids(
    connection: &Connection,
    sql: &str,
    parameters: impl rusqlite::Params,
) -> Result<Vec<String>, String> {
    let mut statement = connection.prepare(sql).map_err(db_error)?;
    let rows = statement
        .query_map(parameters, |row| row.get(0))
        .map_err(db_error)?;
    rows.collect::<rusqlite::Result<Vec<_>>>().map_err(db_error)
}

/// A Project the person removed still has rows pointing at it, because removal
/// is a tombstone rather than a delete. Admission has to ask, or a Loop keeps
/// creating worktrees inside a Project its owner believes is gone.
fn require_live_project(
    connection: &Connection,
    user_id: &str,
    project_id: &str,
) -> Result<(), String> {
    let live: bool = connection
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM repositories \
             WHERE id = ?1 AND user_id = ?2 AND deleted_at IS NULL)",
            params![project_id, user_id],
            |row| row.get(0),
        )
        .map_err(db_error)?;
    if live {
        Ok(())
    } else {
        Err("That Project is no longer available on this Mac.".to_string())
    }
}

fn project_is_live(
    connection: &Connection,
    user_id: &str,
    project_id: &str,
) -> Result<bool, String> {
    connection
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM repositories \
             WHERE id = ?1 AND user_id = ?2 AND deleted_at IS NULL)",
            params![project_id, user_id],
            |row| row.get(0),
        )
        .map_err(db_error)
}

/// The one place a Run is admitted.
///
/// Every trigger goes through here, so the capacity rules, the one-active and
/// one-queued limits, and the idempotency of a repeated trigger are stated once.
/// The unique indexes behind these checks are the real guarantee; these
/// predicates exist to produce a reason a person can read instead of a
/// constraint violation.
fn admit(
    connection: &Connection,
    user_id: &str,
    record: &LoopRecord,
    trigger: TriggerKind,
    scheduled_for_ms: Option<i64>,
    activation_key: &str,
    now_ms: i64,
) -> Result<Admission, String> {
    if let Some(existing) = connection
        .query_row(
            "SELECT id FROM loop_runs WHERE activation_key = ?1",
            params![activation_key],
            |row| row.get::<_, String>(0),
        )
        .optional()
        .map_err(db_error)?
    {
        return Ok(Admission::Existing(existing));
    }
    if record.state == LoopState::Paused {
        return Ok(Admission::Skipped(SkipReason::LoopPaused));
    }
    if !project_is_live(connection, user_id, &record.project_id)? {
        return Ok(Admission::Skipped(SkipReason::ProjectUnavailable));
    }
    let active: i64 = connection
        .query_row(
            "SELECT COUNT(*) FROM loop_runs WHERE loop_id = ?1 \
             AND status IN ('preparing', 'ready', 'blocked')",
            params![record.id],
            |row| row.get(0),
        )
        .map_err(db_error)?;
    if active > 0 {
        return Ok(Admission::Skipped(SkipReason::RunStillActive));
    }
    let queued: i64 = connection
        .query_row(
            "SELECT COUNT(*) FROM loop_runs WHERE loop_id = ?1 AND status = 'queued'",
            params![record.id],
            |row| row.get(0),
        )
        .map_err(db_error)?;
    if queued > 0 {
        return Ok(Admission::Skipped(SkipReason::RunAlreadyQueued));
    }
    // Admission is a queue bound, not an execution bound. A trigger that
    // arrives while the Project is busy still produces a Run; the dispatcher
    // decides when it starts. Only a genuinely unbounded backlog is refused,
    // and with one waiting Run per Loop that takes a hundred Loops on one
    // Project all due at the same moment.
    if project_waiting(connection, &record.project_id)? >= PROJECT_QUEUE_LIMIT {
        return Ok(Admission::Skipped(SkipReason::ProjectQueueFull));
    }
    if host_waiting(connection, user_id)? >= HOST_QUEUE_LIMIT {
        return Ok(Admission::Skipped(SkipReason::HostQueueFull));
    }

    let run_id = format!("run_{}", uuid::Uuid::new_v4());
    connection
        .execute(
            "INSERT INTO loop_runs(id, loop_id, user_id, organization_id, repository_id, \
               trigger_kind, scheduled_for_ms, activation_key, status, version, definition_version, \
               snapshot_name, snapshot_objective, snapshot_max_run_seconds, report_timestamp_ms, \
               created_at_ms, updated_at_ms) \
             VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'queued', 1, ?9, ?10, ?11, ?12, ?13, ?13, ?13)",
            params![
                run_id,
                record.id,
                user_id,
                record.organization_id,
                record.project_id,
                trigger.as_str(),
                scheduled_for_ms,
                activation_key,
                record.version,
                record.name,
                record.objective,
                record.max_run_seconds,
                now_ms,
            ],
        )
        .map_err(db_error)?;
    connection
        .execute(
            "INSERT INTO loop_run_jobs(run_id, state, attempt, fence, not_before_ms, \
               created_at_ms, updated_at_ms) VALUES(?1, 'queued', 0, 0, ?2, ?2, ?2)",
            params![run_id, now_ms],
        )
        .map_err(db_error)?;
    let run = read_run(connection, user_id, &run_id)?
        .ok_or_else(|| "Run could not be admitted".to_string())?;
    enqueue_run_projection(connection, user_id, &run, now_ms)?;
    Ok(Admission::Admitted(run_id))
}

/// Move a Run to a terminal or blocked state and release what it was holding.
fn settle_run(
    connection: &Connection,
    user_id: &str,
    run_id: &str,
    status: RunStatus,
    reason_code: Option<&str>,
    now_ms: i64,
) -> Result<(), String> {
    let terminal_at = if status.is_terminal() {
        Some(now_ms)
    } else {
        None
    };
    connection
        .execute(
            "UPDATE loop_runs SET status = ?2, reason_code = ?3, terminal_at_ms = ?4, \
               version = version + 1, updated_at_ms = ?5 WHERE id = ?1",
            params![run_id, status.as_str(), reason_code, terminal_at, now_ms],
        )
        .map_err(db_error)?;
    if let Some(run) = read_run(connection, user_id, run_id)? {
        enqueue_run_projection(connection, user_id, &run, now_ms)?;
    }
    Ok(())
}

fn owns_claim(
    connection: &Connection,
    run_id: &str,
    worker_id: &str,
    fence: i64,
) -> Result<bool, String> {
    connection
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM loop_run_jobs \
             WHERE run_id = ?1 AND state = 'claimed' AND claimed_by = ?2 AND fence = ?3)",
            params![run_id, worker_id, fence],
            |row| row.get(0),
        )
        .map_err(db_error)
}

/// One notification per Run state, inserted beside the state change it describes.
/// A repeat of the same state is not a second notification.
fn queue_notification(connection: &Connection, run: &RunRecord, now_ms: i64) -> Result<(), String> {
    let notify = matches!(
        run.status,
        RunStatus::Ready | RunStatus::Blocked | RunStatus::Failed | RunStatus::TimeLimitExceeded
    );
    if !notify {
        return Ok(());
    }
    connection
        .execute(
            "INSERT INTO loop_notification_effects(run_id, run_version, state, available_at_ms) \
             VALUES(?1, ?2, 'pending', ?3) ON CONFLICT DO NOTHING",
            params![run.id, run.version, now_ms],
        )
        .map_err(db_error)?;
    Ok(())
}

/// Record why an occurrence did or did not become a Run, and keep the history
/// bounded.
fn record_decision(
    connection: &Connection,
    loop_id: &str,
    occurrence_ms: Option<i64>,
    outcome: &Admission,
    now_ms: i64,
) -> Result<(), String> {
    let (decision, reason, run_id) = match outcome {
        Admission::Admitted(run_id) => ("admitted", "admitted", Some(run_id.as_str())),
        Admission::Existing(run_id) => ("admitted", "already_admitted", Some(run_id.as_str())),
        Admission::Skipped(reason) => ("skipped", reason.as_str(), None),
    };
    connection
        .execute(
            "INSERT INTO loop_admission_decisions(loop_id, occurrence_ms, decided_at_ms, \
               decision, reason_code, run_id) VALUES(?1, ?2, ?3, ?4, ?5, ?6)",
            params![loop_id, occurrence_ms, now_ms, decision, reason, run_id],
        )
        .map_err(db_error)?;
    connection
        .execute(
            "DELETE FROM loop_admission_decisions WHERE loop_id = ?1 AND id NOT IN ( \
               SELECT id FROM loop_admission_decisions WHERE loop_id = ?1 \
               ORDER BY decided_at_ms DESC, id DESC LIMIT ?2)",
            params![loop_id, DECISIONS_KEPT_PER_LOOP],
        )
        .map_err(db_error)?;
    Ok(())
}

/// Queue the organization's copy of a definition.
fn enqueue_loop_projection(
    connection: &Connection,
    user_id: &str,
    record: &LoopRecord,
    deleted: bool,
    now_ms: i64,
) -> Result<(), String> {
    let project = project_identity(connection, &record.project_id)?;
    let payload = serde_json::json!({
        "canonicalRemote": project.canonical_remote,
        "repositoryOrigin": project.origin,
        "projectName": project.name,
        "name": record.name,
        "objective": record.objective,
        "type": record.loop_type,
        "state": record.state,
        "schedule": record.schedule,
        "maxRunSeconds": record.max_run_seconds,
        "version": record.version,
        "deleted": deleted,
    });
    enqueue_projection(
        connection,
        SyncTarget::Loop,
        &record.id,
        &record.id,
        user_id,
        &record.organization_id,
        &record.id,
        &payload.to_string(),
        record.version,
        now_ms,
    )
}

/// Queue the organization's copy of a Run summary.
///
/// It carries no path, no report body, and no objective: a summary is what
/// happened, not where it happened or what somebody wrote.
fn enqueue_run_projection(
    connection: &Connection,
    user_id: &str,
    run: &RunRecord,
    now_ms: i64,
) -> Result<(), String> {
    let organization_id: String = connection
        .query_row(
            "SELECT organization_id FROM loop_runs WHERE id = ?1",
            params![run.id],
            |row| row.get(0),
        )
        .map_err(db_error)?;
    let payload = serde_json::json!({
        "definitionVersion": run.definition_version,
        "triggerKind": run.trigger_kind,
        "status": run.status,
        "reasonCode": run.reason_code,
        "scheduledFor": run.scheduled_for_ms.map(to_rfc3339),
        "startedAt": run.started_at_ms.map(to_rfc3339),
        "finishedAt": run.terminal_at_ms.map(to_rfc3339),
        "version": run.version,
    });
    enqueue_projection(
        connection,
        SyncTarget::Run,
        &run.id,
        &run.loop_id,
        user_id,
        &organization_id,
        &run.loop_id,
        &payload.to_string(),
        run.version,
        now_ms,
    )
}

/// Insert or supersede one outbox row.
///
/// Superseding rather than appending is what keeps an offline burst bounded and
/// makes a version gap impossible: there is only ever one message per target, and
/// it always describes the current state.
///
/// A row that is currently claimed stays claimed. Resetting it to pending while
/// the request it describes is still in flight is what breaks the ordering this
/// table exists to guarantee: the pump would claim the newer payload and send
/// it beside the older one, and the organization could apply them in either
/// order. Keeping the claim means the newer payload waits, the in-flight
/// acknowledgement finds a version it no longer matches, and the row is
/// released for a second send with the newest state - one request at a time,
/// in order.
#[allow(clippy::too_many_arguments)]
fn enqueue_projection(
    connection: &Connection,
    target: SyncTarget,
    target_id: &str,
    serial_key: &str,
    user_id: &str,
    organization_id: &str,
    loop_id: &str,
    payload: &str,
    payload_version: i64,
    now_ms: i64,
) -> Result<(), String> {
    connection
        .execute(
            "INSERT INTO loop_sync_outbox(target_kind, target_id, serial_key, user_id, \
               organization_id, loop_id, payload, payload_version, state, attempt, \
               not_before_ms, created_at_ms, updated_at_ms) \
             VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'pending', 0, ?9, ?9, ?9) \
             ON CONFLICT(target_kind, target_id) DO UPDATE SET \
               payload = excluded.payload, payload_version = excluded.payload_version, \
               state = CASE WHEN loop_sync_outbox.state = 'claimed' THEN 'claimed' \
                            ELSE 'pending' END, \
               claimed_by = CASE WHEN loop_sync_outbox.state = 'claimed' \
                                 THEN loop_sync_outbox.claimed_by ELSE NULL END, \
               lease_until_ms = CASE WHEN loop_sync_outbox.state = 'claimed' \
                                     THEN loop_sync_outbox.lease_until_ms ELSE NULL END, \
               attempt = CASE WHEN loop_sync_outbox.state = 'claimed' \
                              THEN loop_sync_outbox.attempt ELSE 0 END, \
               not_before_ms = excluded.not_before_ms, last_reason_code = NULL, \
               updated_at_ms = excluded.updated_at_ms \
             WHERE excluded.payload_version >= loop_sync_outbox.payload_version",
            params![
                target.as_str(),
                target_id,
                serial_key,
                user_id,
                organization_id,
                loop_id,
                payload,
                payload_version,
                now_ms,
            ],
        )
        .map_err(db_error)?;
    Ok(())
}

/// How a Project is named to the organization: by its remote, not by anything
/// local.
pub(crate) struct ProjectIdentity {
    pub canonical_remote: String,
    pub origin: &'static str,
    pub name: String,
}

fn project_identity(connection: &Connection, project_id: &str) -> Result<ProjectIdentity, String> {
    let (name, remote_url): (String, Option<String>) = connection
        .query_row(
            "SELECT name, remote_url FROM repositories WHERE id = ?1",
            params![project_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(db_error)?;
    let canonical_remote = canonical_remote(remote_url.as_deref().unwrap_or_default());
    Ok(ProjectIdentity {
        origin: if canonical_remote.is_empty() {
            "local"
        } else {
            "remote"
        },
        canonical_remote,
        name,
    })
}

/// Normalize a Git remote into the identity an organization shares.
///
/// Two people who cloned the same repository, one over SSH and one over HTTPS,
/// are working on the same Project and must land on the same record. Only the
/// scheme and host are lowercased: paths are case-sensitive on many hosts, so
/// lowercasing one could merge two genuinely different repositories. An empty
/// result means local-only, which is never shared.
///
/// The same rule exists in `ui/console/cadence/plan-identity.ts` for Plans.
/// Consolidating them onto this one is worth doing, and is deliberately not done
/// inside this feature: it would change how existing Plans resolve their
/// repository, which is its own change with its own risk.
fn canonical_remote(remote_url: &str) -> String {
    let raw = remote_url.trim();
    if raw.is_empty() {
        return String::new();
    }
    let strip = |path: &str| {
        path.trim_end_matches('/')
            .trim_end_matches(".git")
            .trim_end_matches('/')
            .to_string()
    };
    // scp-style SSH: git@host:owner/repo.git
    if let Some((prefix, path)) = raw.split_once(':') {
        if let Some((_, host)) = prefix.split_once('@') {
            if !host.is_empty() && !path.starts_with("//") {
                return format!("{}/{}", host.to_lowercase(), strip(path));
            }
        }
    }
    if let Some((scheme_and_host, path)) = raw.split_once("://").and_then(|(_, rest)| {
        rest.split_once('/')
            .map(|(host, path)| (host.to_string(), path.to_string()))
    }) {
        let host = scheme_and_host
            .rsplit_once('@')
            .map(|(_, host)| host)
            .unwrap_or(&scheme_and_host)
            .to_lowercase();
        return format!("{host}/{}", strip(&path));
    }
    strip(raw)
}

fn to_rfc3339(ms: i64) -> String {
    chrono::DateTime::from_timestamp_millis(ms)
        .unwrap_or_else(|| chrono::DateTime::from_timestamp_millis(0).expect("epoch is valid"))
        .to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::tests::store_with_conversation;

    const NOW: i64 = 1_757_000_000_000;

    fn goal_loop(store: &Store, id: &str) -> LoopRecord {
        store
            .create_loop(
                "user-1",
                &NewLoop {
                    id: id.to_string(),
                    organization_id: "org-1".into(),
                    project_id: "repository-1".into(),
                    name: "Reduce flaky tests".into(),
                    objective: "Find and fix the flakiest test.".into(),
                    loop_type: LoopType::Goal,
                    schedule: None,
                    max_run_seconds: 7200,
                    next_due_at_ms: None,
                },
                NOW,
            )
            .unwrap()
    }

    fn run_of(store: &Store, loop_id: &str) -> RunRecord {
        store
            .list_loop_runs("user-1", loop_id, 10, None)
            .unwrap()
            .into_iter()
            .next()
            .expect("the Loop has a Run")
    }

    /// A Goal Loop that was created without admitting its first Run would look
    /// like it is working while doing nothing, so both land together or neither
    /// does.
    #[test]
    fn creating_a_goal_loop_admits_its_first_run_and_queues_the_work() {
        let store = store_with_conversation();
        let created = goal_loop(&store, "loop-1");
        assert_eq!(created.version, 1);
        let run = run_of(&store, "loop-1");
        assert_eq!(run.status, RunStatus::Queued);
        assert_eq!(run.trigger_kind, TriggerKind::GoalInitial);
        assert_eq!(
            run.name, "Reduce flaky tests",
            "a Run snapshots what it was asked to do, so later edits cannot rewrite history",
        );
    }

    /// The whole point of an activation key: the same trigger, however many
    /// times it is delivered, is one Run.
    #[test]
    fn a_repeated_trigger_returns_the_run_it_already_created() {
        let store = store_with_conversation();
        goal_loop(&store, "loop-1");
        let run = run_of(&store, "loop-1");
        store
            .stop_loop_run("user-1", &run.id, run.version, NOW)
            .unwrap();

        let first = store
            .start_loop_run("user-1", "loop-1", "request-1", NOW)
            .unwrap();
        let repeat = store
            .start_loop_run("user-1", "loop-1", "request-1", NOW)
            .unwrap();
        let Admission::Admitted(admitted) = first else {
            panic!("the first request should admit a Run: {first:?}");
        };
        assert_eq!(repeat, Admission::Existing(admitted));
    }

    /// A ready Run holds its Loop's only active place until it is settled, and a
    /// person needs to be told why the next occurrence did not start.
    #[test]
    fn a_second_occurrence_is_skipped_and_the_reason_is_recorded() {
        let store = store_with_conversation();
        goal_loop(&store, "loop-1");
        let outcome = store
            .admit_scheduled_occurrence(
                "user-1",
                "loop-1",
                NOW + 60_000,
                &[],
                Some(NOW + 120_000),
                NOW,
            )
            .unwrap();
        assert_eq!(outcome, Admission::Skipped(SkipReason::RunAlreadyQueued));

        let connection = store.lock_connection().unwrap();
        let (decision, reason): (String, String) = connection
            .query_row(
                "SELECT decision, reason_code FROM loop_admission_decisions \
                 WHERE loop_id = 'loop-1' ORDER BY id DESC LIMIT 1",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(
            (decision.as_str(), reason.as_str()),
            ("skipped", "run_already_queued")
        );
    }

    /// The bug this prevents: a Mac that slept through a Run's time limit wakes
    /// up with its capacity held by Runs that are already over, and admits
    /// nothing until somebody notices.
    #[test]
    fn a_ready_run_past_its_deadline_stops_holding_capacity() {
        let store = store_with_conversation();
        goal_loop(&store, "loop-1");
        let run = run_of(&store, "loop-1");
        let claimed = store
            .claim_loop_job("user-1", "worker-1", NOW)
            .unwrap()
            .expect("the queued job is claimable");
        store
            .settle_loop_run_ready(
                "user-1",
                &run.id,
                "worker-1",
                claimed.fence,
                &ReportRecord {
                    relative_path: "loop-1/runs/run-1/report.md".into(),
                    byte_length: 42,
                    sha256: "a".repeat(64),
                    commit_sha: None,
                },
                NOW,
            )
            .unwrap();

        let connection = store.lock_connection().unwrap();
        let before = host_executing(&connection, "user-1", NOW).unwrap();
        let after = host_executing(&connection, "user-1", NOW + 7200 * 1000 + 1).unwrap();
        drop(connection);
        assert_eq!((before, after), (1, 0));

        let changed = store
            .reconcile_loop_state("user-1", NOW + 7200 * 1000 + 1)
            .unwrap();
        assert_eq!(changed, 1);
        assert_eq!(
            run_of(&store, "loop-1").status,
            RunStatus::TimeLimitExceeded
        );
    }

    /// A worker whose lease expired may still be running. It must not be able to
    /// settle a Run that somebody else now owns.
    #[test]
    fn a_worker_that_lost_its_claim_cannot_settle_the_run() {
        let store = store_with_conversation();
        goal_loop(&store, "loop-1");
        let run = run_of(&store, "loop-1");
        let stale = store
            .claim_loop_job("user-1", "worker-1", NOW)
            .unwrap()
            .expect("the queued job is claimable");

        // The lease expires and recovery hands the job back to the queue.
        store
            .reconcile_loop_state("user-1", NOW + LEASE_MS + 1)
            .unwrap();
        assert!(!store
            .renew_loop_job(&run.id, "worker-1", stale.fence, NOW + LEASE_MS + 2)
            .unwrap());

        let settled = store
            .settle_loop_run_ready(
                "user-1",
                &run.id,
                "worker-1",
                stale.fence,
                &ReportRecord {
                    relative_path: "loop-1/runs/run-1/report.md".into(),
                    byte_length: 42,
                    sha256: "a".repeat(64),
                    commit_sha: None,
                },
                NOW + LEASE_MS + 2,
            )
            .unwrap();
        assert!(!settled, "a fenced-out worker must not settle the Run");
        assert_eq!(run_of(&store, "loop-1").status, RunStatus::Queued);
    }

    /// An offline burst must not become a queue of messages that have to be
    /// replayed in order. One target has one message, and it is always current.
    #[test]
    fn projections_coalesce_and_a_superseded_acknowledgement_does_not_drop_new_state() {
        let store = store_with_conversation();
        goal_loop(&store, "loop-1");
        let run = run_of(&store, "loop-1");

        let claimed = store
            .claim_loop_sync("user-1", "sync-1", NOW)
            .unwrap()
            .expect("there is work to publish");
        // While that request is in flight the Run moves on, superseding it.
        store
            .stop_loop_run("user-1", &run.id, run.version, NOW + 1)
            .unwrap();

        let rows: i64 = {
            let connection = store.lock_connection().unwrap();
            connection
                .query_row(
                    "SELECT COUNT(*) FROM loop_sync_outbox WHERE target_kind = 'run'",
                    [],
                    |row| row.get(0),
                )
                .unwrap()
        };
        assert_eq!(rows, 1, "one target has one message, never a backlog");

        if claimed.target == SyncTarget::Run {
            store
                .acknowledge_loop_sync(
                    SyncTarget::Run,
                    &claimed.target_id,
                    claimed.payload_version,
                    NOW + 2,
                )
                .unwrap();
            let connection = store.lock_connection().unwrap();
            let state: String = connection
                .query_row(
                    "SELECT state FROM loop_sync_outbox WHERE target_kind = 'run'",
                    [],
                    |row| row.get(0),
                )
                .unwrap();
            assert_eq!(
                state, "pending",
                "acknowledging the version that was sent must not discard the newer one",
            );
        }
    }

    /// A Mac asleep for a week owes its owner one Run and an explanation for the
    /// days it missed. Without the explanation, "it did not run on Tuesday" is
    /// unanswerable, which is the single most common question a scheduler gets.
    #[test]
    fn missed_occurrences_are_recorded_not_silently_dropped() {
        let store = store_with_conversation();
        goal_loop(&store, "loop-1");
        let run = run_of(&store, "loop-1");
        store
            .stop_loop_run("user-1", &run.id, run.version, NOW)
            .unwrap();

        store
            .admit_scheduled_occurrence(
                "user-1",
                "loop-1",
                NOW + 60_000,
                &[
                    MissedOccurrence {
                        occurrence_ms: Some(NOW - 60_000),
                        reason: SkipReason::ExecUnavailable,
                    },
                    MissedOccurrence {
                        occurrence_ms: Some(NOW - 120_000),
                        reason: SkipReason::ExecUnavailable,
                    },
                    MissedOccurrence {
                        occurrence_ms: None,
                        reason: SkipReason::NonexistentLocalTime,
                    },
                ],
                None,
                NOW + 60_000,
            )
            .unwrap();

        let connection = store.lock_connection().unwrap();
        let skipped: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM loop_admission_decisions \
                 WHERE loop_id = 'loop-1' AND decision = 'skipped' \
                   AND reason_code IN ('exec_unavailable', 'nonexistent_local_time')",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(skipped, 3, "each missed day is accounted for");
        // A count cannot answer "why did this not run on Tuesday". The moment
        // each missed occurrence was due is recorded with it, and the one that
        // had no moment - the day the clocks skipped it - says so instead of
        // inventing one.
        let dated: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM loop_admission_decisions \
                 WHERE loop_id = 'loop-1' AND reason_code = 'exec_unavailable' \
                   AND occurrence_ms IS NOT NULL",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(
            dated, 2,
            "a missed occurrence carries the moment it was due"
        );
        let admitted: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM loop_admission_decisions \
                 WHERE loop_id = 'loop-1' AND decision = 'admitted'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(
            admitted, 2,
            "the Goal Run and the caught-up occurrence, not four"
        );
    }

    /// Removing a Project is a tombstone, not a delete, so admission has to ask.
    /// Otherwise a Loop keeps preparing worktrees inside a Project its owner
    /// believes is gone.
    #[test]
    fn a_removed_project_stops_admitting_runs() {
        let store = store_with_conversation();
        goal_loop(&store, "loop-1");
        let run = run_of(&store, "loop-1");
        store
            .stop_loop_run("user-1", &run.id, run.version, NOW)
            .unwrap();
        store
            .soft_delete_repository("user-1", "repository-1")
            .unwrap();

        assert_eq!(
            store
                .start_loop_run("user-1", "loop-1", "request-1", NOW + 1)
                .unwrap(),
            Admission::Skipped(SkipReason::ProjectUnavailable),
        );
    }

    /// Two people cloning one repository, one over SSH and one over HTTPS, are
    /// working on the same Project and have to reach the same record.
    #[test]
    fn a_remote_normalizes_to_one_shared_identity() {
        let cases = [
            ("git@github.com:Acme/Repo.git", "github.com/Acme/Repo"),
            ("https://github.com/Acme/Repo.git", "github.com/Acme/Repo"),
            ("https://GitHub.com/Acme/Repo", "github.com/Acme/Repo"),
            ("ssh://git@github.com/Acme/Repo.git", "github.com/Acme/Repo"),
            ("https://user@github.com/Acme/Repo/", "github.com/Acme/Repo"),
            ("", ""),
            ("   ", ""),
        ];
        for (input, expected) in cases {
            assert_eq!(canonical_remote(input), expected, "normalizing {input}");
        }
        // Path case is preserved: many hosts are case-sensitive there, so folding
        // it would merge two genuinely different repositories.
        assert_ne!(
            canonical_remote("git@github.com:acme/repo.git"),
            canonical_remote("git@github.com:Acme/Repo.git"),
        );
    }

    /// Insert a Run directly, which is the only way to build the histories
    /// these tests are about without running a worker. The schema's own checks
    /// still apply, so a `ready` Run gets the start and deadline a real one
    /// would have.
    fn seed_run(store: &Store, id: &str, loop_id: &str, status: &str, created_at_ms: i64) {
        seed_run_in(store, id, loop_id, "repository-1", status, created_at_ms);
    }

    fn seed_run_in(
        store: &Store,
        id: &str,
        loop_id: &str,
        project_id: &str,
        status: &str,
        created_at_ms: i64,
    ) {
        let connection = store.lock_connection().unwrap();
        let live = status == "ready";
        connection
            .execute(
                "INSERT INTO loop_runs(id, loop_id, user_id, organization_id, repository_id, \
                   trigger_kind, activation_key, status, version, definition_version, \
                   snapshot_name, snapshot_objective, snapshot_max_run_seconds, \
                   report_timestamp_ms, started_at_ms, deadline_at_ms, terminal_at_ms, \
                   reason_code, created_at_ms, updated_at_ms) \
                 VALUES(?1, ?2, 'user-1', 'org-1', ?6, 'run_now', ?1, ?3, 1, 1, \
                   'Seeded', 'Objective', 3600, ?4, ?7, ?8, ?5, 'seeded', ?4, ?4)",
                params![
                    id,
                    loop_id,
                    status,
                    created_at_ms,
                    if matches!(status, "failed" | "time_limit_exceeded" | "stopped") {
                        Some(created_at_ms)
                    } else {
                        None
                    },
                    project_id,
                    live.then_some(created_at_ms),
                    live.then_some(created_at_ms + 3600 * 1000),
                ],
            )
            .unwrap();
    }

    /// A Loop on a Project, with no Run of its own, so a test can fill a
    /// Project's execution slots without tripping the one-Run-per-Loop rule.
    fn filler_loop(store: &Store, id: &str, project_id: &str) {
        store
            .create_loop(
                "user-1",
                &NewLoop {
                    id: id.to_string(),
                    organization_id: "org-1".into(),
                    project_id: project_id.to_string(),
                    name: id.into(),
                    objective: "Objective".into(),
                    loop_type: LoopType::Scheduled,
                    schedule: Some(Schedule {
                        local_time: "09:00".into(),
                        weekdays: 127,
                        timezone: "UTC".into(),
                    }),
                    max_run_seconds: 3600,
                    next_due_at_ms: Some(NOW + 86_400_000),
                },
                NOW,
            )
            .unwrap();
    }

    /// Fill a Project's execution slots with live Runs, one Loop each.
    fn saturate(store: &Store, project_id: &str, prefix: &str) {
        for index in 0..PROJECT_EXECUTION_LIMIT {
            let loop_id = format!("{prefix}-loop-{index}");
            filler_loop(store, &loop_id, project_id);
            seed_run_in(
                store,
                &format!("{prefix}-live-{index}"),
                &loop_id,
                project_id,
                "ready",
                NOW - 1_000,
            );
        }
    }

    /// Waiting is not the same as being refused.
    ///
    /// The ten-Run limit is an execution limit: how much may be prepared and
    /// live at once. It used to be enforced at admission, which quietly turned
    /// it into a hard ceiling on how much work a Project could ever be asked to
    /// do - the eleventh occurrence was dropped, with a reason nobody would see
    /// until they went looking for why last night did nothing. A trigger that
    /// arrives while a Project is busy must still produce a Run; the dispatcher
    /// decides when it starts.
    #[test]
    fn a_trigger_that_arrives_while_a_project_is_busy_waits_instead_of_being_dropped() {
        let store = store_with_conversation();
        saturate(&store, "repository-1", "busy");
        {
            let connection = store.lock_connection().unwrap();
            assert_eq!(
                host_executing(&connection, "user-1", NOW).unwrap(),
                PROJECT_EXECUTION_LIMIT,
                "the Project is at its execution limit",
            );
        }

        // Creating the Loop admits its first Run, at capacity.
        goal_loop(&store, "loop-1");
        let waiting = run_of(&store, "loop-1");
        assert_eq!(
            waiting.status,
            RunStatus::Queued,
            "the Run exists and is waiting, not discarded",
        );

        // And it stays waiting: the dispatcher starts nothing while the
        // Project has nothing free.
        assert!(
            store
                .claim_loop_job("user-1", "worker-1", NOW)
                .unwrap()
                .is_none(),
            "a full Project starts nothing",
        );

        // One live Run finishes, and the waiting Run starts by itself - no new
        // trigger, nothing for a person to do.
        store
            .lock_connection()
            .unwrap()
            .execute(
                "UPDATE loop_runs SET status = 'stopped', terminal_at_ms = ?1, \
                   reason_code = 'stopped_by_person' WHERE id = 'busy-live-0'",
                params![NOW],
            )
            .unwrap();
        let claimed = store
            .claim_loop_job("user-1", "worker-1", NOW)
            .unwrap()
            .expect("the freed slot starts the Run that was waiting");
        assert_eq!(claimed.run.id, waiting.id);
    }

    /// One saturated Project must not stop every other Project.
    ///
    /// The per-Project limit used to be checked on the winner of the candidate
    /// query, which is head-of-line blocking by construction: the oldest
    /// waiting Run belonging to a full Project is picked, rejected, and picked
    /// again on the next pass, while a Run on an idle Project waits behind it
    /// forever. A full Project is now not a candidate at all.
    #[test]
    fn a_full_project_does_not_block_another_projects_run() {
        let store = store_with_conversation();
        store
            .lock_connection()
            .unwrap()
            .execute(
                "INSERT INTO repositories(id, user_id, name, origin, path, base_branch, \
                   created_at, updated_at) \
                 VALUES('repository-2', 'user-1', 'Other', 'local', '/tmp/other', 'main', 1, 1)",
                [],
            )
            .unwrap();
        saturate(&store, "repository-1", "busy");

        // The full Project's waiting Run is the oldest, so it wins every
        // ordering that does not exclude it.
        filler_loop(&store, "loop-waiting", "repository-1");
        seed_run_in(
            &store,
            "waiting-full",
            "loop-waiting",
            "repository-1",
            "queued",
            NOW - 4_000,
        );
        store
            .lock_connection()
            .unwrap()
            .execute(
                "INSERT INTO loop_run_jobs(run_id, state, attempt, fence, not_before_ms, \
                   created_at_ms, updated_at_ms) \
                 VALUES('waiting-full', 'queued', 0, 0, ?1, ?1, ?1)",
                params![NOW - 4_000],
            )
            .unwrap();

        let second = store
            .create_loop(
                "user-1",
                &NewLoop {
                    id: "loop-2".into(),
                    organization_id: "org-1".into(),
                    project_id: "repository-2".into(),
                    name: "Other Project".into(),
                    objective: "Something else entirely.".into(),
                    loop_type: LoopType::Goal,
                    schedule: None,
                    max_run_seconds: 7200,
                    next_due_at_ms: None,
                },
                NOW,
            )
            .unwrap();

        let claimed = store
            .claim_loop_job("user-1", "worker-1", NOW)
            .unwrap()
            .expect("the idle Project's Run is claimable");
        assert_eq!(
            claimed.run.loop_id, second.id,
            "the idle Project starts, and the saturated one keeps waiting",
        );
    }

    /// A blocked Run waits for a person, and a person may take days. Charging
    /// it an execution slot was how ten blocked Runs could stop a Project from
    /// ever running anything again. Its disk is bounded by retention instead,
    /// which is a different question with a different answer.
    #[test]
    fn a_blocked_run_never_holds_an_execution_slot() {
        let store = store_with_conversation();
        goal_loop(&store, "loop-1");
        for index in 0..PROJECT_EXECUTION_LIMIT {
            seed_run(
                &store,
                &format!("blocked-{index}"),
                "loop-1",
                "blocked",
                NOW - 1000,
            );
        }
        // Holding a real worktree, which is the case that used to count. Disk
        // is the reaper's problem; execution slots are not.
        seed_workspace(&store, "loop-1", "blocked-0", true, NOW);
        let connection = store.lock_connection().unwrap();
        assert_eq!(
            host_executing(&connection, "user-1", NOW).unwrap(),
            0,
            "nothing is executing: blocked Runs are waiting for a person",
        );
        drop(connection);
        assert!(
            store
                .claim_loop_job("user-1", "worker-1", NOW)
                .unwrap()
                .is_some(),
            "and the Project can still start work",
        );
    }

    /// Give a Loop a workspace on disk, a Thread that points at it, and a
    /// committed report for the Run that used it last, which is the state every
    /// reclaim decision reads.
    fn seed_workspace(store: &Store, loop_id: &str, run_id: &str, provisioned: bool, at_ms: i64) {
        let connection = store.lock_connection().unwrap();
        let thread_id = loop_workspace_thread_id(loop_id);
        connection
            .execute(
                "INSERT INTO threads(id, repository_id, user_id, title, last_active, \
                   created_at, updated_at, branch, worktree_path) \
                 VALUES(?1, 'repository-1', 'user-1', 'Run', 1, 1, 1, ?1, ?2)",
                params![thread_id, format!("/tmp/{thread_id}")],
            )
            .unwrap();
        connection
            .execute(
                "INSERT INTO loop_workspaces(loop_id, thread_id, branch_name, state, \
                   last_run_id, claim_fence, created_at_ms, updated_at_ms) \
                 VALUES(?1, ?2, ?2, ?3, ?4, 1, ?5, ?5)",
                params![
                    loop_id,
                    thread_id,
                    if provisioned {
                        "provisioned"
                    } else {
                        "reserved"
                    },
                    run_id,
                    at_ms
                ],
            )
            .unwrap();
        if provisioned {
            connection
                .execute(
                    "INSERT INTO loop_run_reports(run_id, relative_path, byte_length, sha256, \
                       written_at_ms, commit_sha) \
                     VALUES(?1, '.exec/report.md', 42, ?2, ?3, ?4)",
                    params![run_id, "a".repeat(64), at_ms, "b".repeat(40)],
                )
                .unwrap();
        }
    }

    const DAY_MS: i64 = 24 * 60 * 60 * 1000;

    /// A blocked Run holds no execution slot, so its disk has to be bounded by
    /// something else. It is bounded by age alone: the workspace is the
    /// evidence the person is being asked to look at, so a newer Run must
    /// never evict it, and after a fortnight of prompts the report is in Git
    /// either way.
    #[test]
    fn a_blocked_workspace_is_reclaimed_on_age_and_never_on_recency() {
        let store = store_with_conversation();
        filler_loop(&store, "loop-blocked", "repository-1");
        seed_run_in(
            &store,
            "blocked-1",
            "loop-blocked",
            "repository-1",
            "blocked",
            NOW - 30 * DAY_MS,
        );
        seed_workspace(&store, "loop-blocked", "blocked-1", true, NOW - 30 * DAY_MS);

        // Recent enough to still be somebody's business, and the only
        // workspace there is - so neither rule applies.
        let kept = store
            .reclaimable_loop_workspaces("user-1", 60 * DAY_MS, 1, NOW)
            .unwrap();
        assert!(
            kept.is_empty(),
            "a blocked Run inside the retention window keeps its workspace",
        );

        // Newer finished Runs must not evict it either, which is what the
        // per-Project rule would do.
        for index in 0..3 {
            let loop_id = format!("loop-finished-{index}");
            filler_loop(&store, &loop_id, "repository-1");
            seed_run_in(
                &store,
                &format!("finished-{index}"),
                &loop_id,
                "repository-1",
                "stopped",
                NOW - 1_000,
            );
            seed_workspace(
                &store,
                &loop_id,
                &format!("finished-{index}"),
                true,
                NOW - 1_000,
            );
        }
        let by_recency = store
            .reclaimable_loop_workspaces("user-1", 60 * DAY_MS, 1, NOW)
            .unwrap();
        assert!(
            by_recency.iter().all(|entry| entry.run_id != "blocked-1"),
            "a blocked Run is never evicted to make room for newer Runs",
        );

        // Past the window, it is reclaimable like anything else.
        let by_age = store
            .reclaimable_loop_workspaces("user-1", 14 * DAY_MS, 10, NOW)
            .unwrap();
        assert!(
            by_age.iter().any(|entry| entry.run_id == "blocked-1"),
            "past the retention window the disk comes back",
        );
    }

    /// A reservation is written before Git runs, so a preparation that failed
    /// in between leaves a record pointing at a directory that never existed.
    /// Nothing can be recovered from it, and while it stayed it kept a Thread
    /// row offering to open a folder that was never there.
    #[test]
    fn a_reservation_with_no_workspace_behind_it_is_offered_for_forgetting() {
        let store = store_with_conversation();
        filler_loop(&store, "loop-phantom", "repository-1");
        seed_run_in(
            &store,
            "phantom-1",
            "loop-phantom",
            "repository-1",
            "blocked",
            NOW - 60_000,
        );
        seed_workspace(&store, "loop-phantom", "phantom-1", false, NOW - 60_000);

        assert!(
            store
                .unbacked_loop_reservations("user-1", NOW - 300_000)
                .unwrap()
                .is_empty(),
            "a reservation made moments ago may still be a workspace being created",
        );
        let stale = store.unbacked_loop_reservations("user-1", NOW).unwrap();
        assert_eq!(stale.len(), 1);
        assert_eq!(stale[0].run_id, "phantom-1");
        assert!(
            stale[0].report_commit_sha.is_none(),
            "there is nothing committed to lose",
        );

        // And it is never confused with a real workspace, which is what
        // retention is for.
        assert!(store
            .reclaimable_loop_workspaces("user-1", 0, 1, NOW)
            .unwrap()
            .iter()
            .all(|entry| entry.run_id != "phantom-1"));
    }

    /// Downtime has to be evidence, not inference.
    ///
    /// The runtime used to measure availability with a monotonic clock, which
    /// is reset by every restart and knows nothing about the hours the process
    /// did not exist. This is the durable record it was replaced with: one row,
    /// advanced by each pass, returning the moment it last saw one.
    #[test]
    fn availability_is_recorded_and_never_walks_backwards() {
        let store = store_with_conversation();
        assert_eq!(
            store.observe_loop_availability("user-1", NOW).unwrap(),
            None,
            "the first pass has nothing to compare against",
        );
        assert_eq!(
            store
                .observe_loop_availability("user-1", NOW + 30_000)
                .unwrap(),
            Some(NOW),
            "the previous moment is what a gap is measured from",
        );
        // A pass with an older clock reading - a corrected system clock, a
        // queued task settling late - must not rewrite history to be younger.
        assert_eq!(
            store
                .observe_loop_availability("user-1", NOW - 600_000)
                .unwrap(),
            Some(NOW + 30_000),
        );
        assert_eq!(
            store
                .observe_loop_availability("user-1", NOW + 60_000)
                .unwrap(),
            Some(NOW + 30_000),
        );
    }

    /// The reservation is what makes a worktree attributable to a Loop. Its
    /// inner result carries real information, and the worker used to check only
    /// whether the blocking task ran: a refused write looked exactly like a
    /// successful one, and Git then created a workspace nothing durable owned.
    #[test]
    fn a_refused_workspace_reservation_reports_failure() {
        let store = store_with_conversation();
        assert!(
            store
                .reserve_loop_workspace(
                    "loop-that-does-not-exist",
                    "run-x",
                    "thread-x",
                    "branch-x",
                    1,
                    NOW
                )
                .is_err(),
            "a reservation for an unknown Loop is refused, and says so",
        );
        goal_loop(&store, "loop-1");
        let run = run_of(&store, "loop-1");
        let thread = loop_workspace_thread_id("loop-1");
        let first = store
            .reserve_loop_workspace("loop-1", &run.id, &thread, &thread, 1, NOW)
            .expect("the first Run of a Loop invents the workspace");
        assert_eq!(first.thread_id, thread);

        // The second Run is told the same identity rather than inventing its
        // own, which is what keeps one Loop to one checkout.
        store
            .lock_connection()
            .unwrap()
            .execute(
                "UPDATE loop_runs SET status = 'stopped', terminal_at_ms = 1 WHERE id = ?1",
                params![run.id],
            )
            .unwrap();
        seed_run(&store, "run-2", "loop-1", "preparing", NOW + 1);
        let second = store
            .reserve_loop_workspace("loop-1", "run-2", "proposed-elsewhere", "elsewhere", 2, NOW)
            .expect("a later Run inherits the workspace");
        assert_eq!(second.thread_id, first.thread_id);
        assert_eq!(second.branch_name, first.branch_name);
    }

    /// Diagnostics have to distinguish work waiting behind a Project that is
    /// legitimately busy from work waiting for no reason. One number for both
    /// would report a healthy queue as a fault every time somebody is busy.
    #[test]
    fn queue_depths_separate_waiting_from_executing_and_explain_it() {
        let store = store_with_conversation();
        // A goal Loop starts a Run of its own, so the baseline is read rather
        // than assumed.
        goal_loop(&store, "loop-1");
        let baseline = store.loop_queue_depths("user-1", NOW).unwrap();
        filler_loop(&store, "loop-2", "repository-1");
        seed_run_in(&store, "queued-1", "loop-2", "repository-1", "queued", NOW);

        let depths = store.loop_queue_depths("user-1", NOW).unwrap();
        assert_eq!(depths.executing, baseline.executing);
        assert_eq!(depths.waiting, baseline.waiting + 1);
        assert_eq!(depths.oldest_waiting_at_ms, Some(NOW));
        assert_eq!(
            depths.projects_at_capacity, 0,
            "one Run executing is not a Project at its limit",
        );

        saturate(&store, "repository-1", "busy");
        let depths = store.loop_queue_depths("user-1", NOW).unwrap();
        assert_eq!(
            depths.projects_at_capacity, 1,
            "now the waiting Run has an explanation, and it is not a fault",
        );
    }

    /// A problem a person has dealt with has to be able to leave the list, and
    /// a problem belonging to a deleted Loop must never be in it: opening it
    /// leads nowhere.
    ///
    /// This is what closes a notification without anybody dismissing it: the
    /// condition source stops reporting the condition, and reconciliation does
    /// the rest.
    #[test]
    fn attention_can_be_cleared_and_never_outlives_its_loop() {
        let store = store_with_conversation();
        let created = goal_loop(&store, "loop-1");
        seed_run(&store, "failed-1", "loop-1", "failed", NOW);
        seed_run(&store, "expired-1", "loop-1", "time_limit_exceeded", NOW);
        let waiting = store.open_loop_conditions("user-1").unwrap();
        assert_eq!(
            waiting.len(),
            2,
            "reaching a time limit is a Run that did not do what it was asked, \
             which is the same question as a failure",
        );

        store
            .acknowledge_loop_attention("user-1", "failed-1", NOW + 1)
            .unwrap();
        let waiting = store.open_loop_conditions("user-1").unwrap();
        assert_eq!(waiting.len(), 1);
        assert_eq!(waiting[0].run_id, "expired-1");
        assert_eq!(
            read_run(&store.lock_connection().unwrap(), "user-1", "failed-1")
                .unwrap()
                .unwrap()
                .status,
            RunStatus::Failed,
            "acknowledging records that somebody looked; it never rewrites history",
        );

        store
            .delete_loop("user-1", "loop-1", created.version, NOW + 2)
            .unwrap();
        assert!(
            store.open_loop_conditions("user-1").unwrap().is_empty(),
            "a deleted Loop leaves nothing behind that opens nowhere",
        );
    }

    /// A Loop that has run for a year has more history than one page, and the
    /// second page has to continue from the first rather than from an offset
    /// that shifts every time a Run is admitted.
    #[test]
    fn run_history_continues_from_the_last_row_rather_than_an_offset() {
        let store = store_with_conversation();
        goal_loop(&store, "loop-1");
        for index in 0..5 {
            seed_run(
                &store,
                &format!("old-{index}"),
                "loop-1",
                "stopped",
                NOW - 1000 * (index + 1),
            );
        }
        let first = store.list_loop_runs("user-1", "loop-1", 3, None).unwrap();
        assert_eq!(first.len(), 3);
        let last = first.last().unwrap();
        let second = store
            .list_loop_runs(
                "user-1",
                "loop-1",
                3,
                Some(RunCursor {
                    created_at_ms: last.created_at_ms,
                    id: last.id.clone(),
                }),
            )
            .unwrap();
        assert_eq!(second.len(), 3);
        assert!(
            second
                .iter()
                .all(|run| !first.iter().any(|seen| seen.id == run.id)),
            "a page never repeats a row the caller already has",
        );
    }

    /// Ordering by what is due is what keeps a quiet Loop from starving behind
    /// busy ones: admitting a Run touches its Loop, so a page ordered by recent
    /// change is refilled by exactly the Loops that were already served.
    #[test]
    fn the_scheduler_sees_the_loop_that_has_been_due_longest_first() {
        let store = store_with_conversation();
        for (id, due) in [
            ("loop-recent", NOW - 1_000),
            ("loop-stale", NOW - 600_000),
            ("loop-future", NOW + 600_000),
        ] {
            store
                .create_loop(
                    "user-1",
                    &NewLoop {
                        id: id.to_string(),
                        organization_id: "org-1".into(),
                        project_id: "repository-1".into(),
                        name: id.into(),
                        objective: "Objective".into(),
                        loop_type: LoopType::Scheduled,
                        schedule: Some(Schedule {
                            local_time: "09:00".into(),
                            weekdays: 127,
                            timezone: "UTC".into(),
                        }),
                        max_run_seconds: 3600,
                        next_due_at_ms: Some(due),
                    },
                    NOW,
                )
                .unwrap();
        }
        let due: Vec<String> = store
            .due_scheduled_loops("user-1", NOW, 10)
            .unwrap()
            .into_iter()
            .map(|record| record.id)
            .collect();
        assert_eq!(due, vec!["loop-stale", "loop-recent"]);
    }

    /// Strict ordering is the whole point of one row per target. Resetting a
    /// claimed row to pending because newer state arrived would let the pump
    /// send the newer payload while the older request is still in flight, and
    /// the organization could apply them in either order.
    #[test]
    fn a_change_during_an_in_flight_publish_waits_rather_than_racing_it() {
        let store = store_with_conversation();
        goal_loop(&store, "loop-1");
        let run = run_of(&store, "loop-1");
        let in_flight = store
            .claim_loop_sync("user-1", "sync-1", NOW)
            .unwrap()
            .expect("there is work to publish");

        // Newer state lands while that request is still out.
        store
            .stop_loop_run("user-1", &run.id, run.version, NOW + 1)
            .unwrap();
        assert!(
            store
                .claim_loop_sync("user-1", "sync-2", NOW + 2)
                .unwrap()
                .is_none_or(|claimed| claimed.target_id != in_flight.target_id),
            "the row a request already owns must not be handed to a second sender",
        );

        // The in-flight request finishes and acknowledges the version it sent.
        store
            .acknowledge_loop_sync(
                in_flight.target,
                &in_flight.target_id,
                in_flight.payload_version,
                NOW + 3,
            )
            .unwrap();
        let next = store
            .claim_loop_sync("user-1", "sync-3", NOW + 4)
            .unwrap()
            .expect("the superseded state is still owed to the organization");
        assert!(next.payload_version > in_flight.payload_version);
    }
}
