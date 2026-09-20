use rusqlite::{params, OptionalExtension, Transaction, TransactionBehavior};

use super::board::{row_to_goal, GOAL_COLUMNS, RUN_COLUMNS};
use super::projection_payload::{goal_payload, read_goal_for_projection, run_payload};
use super::runs::row_to_run;
use super::{GoalRecord, RunRecord};
use crate::store::{db_error, Store};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GoalProjectionTarget {
    Goal,
    Run,
}

impl GoalProjectionTarget {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Goal => "goal",
            Self::Run => "run",
        }
    }

    pub(super) fn parse(value: &str) -> Result<Self, String> {
        match value {
            "goal" => Ok(Self::Goal),
            "run" => Ok(Self::Run),
            _ => Err("Goal projection target is not valid.".to_string()),
        }
    }
}

#[derive(Debug, Clone)]
pub struct ClaimedGoalProjection {
    pub target: GoalProjectionTarget,
    pub target_id: String,
    pub organization_id: String,
    pub goal_id: String,
    pub payload: String,
    pub payload_version: i64,
    /// Opaque, single-claim ownership proof persisted in `claimed_by`.
    pub claim_token: String,
}

struct PendingGoalProjection<'a> {
    target: GoalProjectionTarget,
    target_id: &'a str,
    user_id: &'a str,
    organization_id: &'a str,
    goal_id: &'a str,
    payload: &'a str,
    payload_version: i64,
}

fn enqueue(
    transaction: &Transaction<'_>,
    projection: &PendingGoalProjection<'_>,
    now_ms: i64,
) -> Result<(), String> {
    if projection.payload.len() < 2 || projection.payload.len() > 65_536 {
        return Err("Goal projection is too large.".to_string());
    }
    transaction
        .execute(
            "INSERT INTO goal_projection_outbox(
               target_kind,target_id,serial_key,user_id,organization_id,goal_id,payload,payload_version,
               state,attempt,not_before_ms,created_at_ms,updated_at_ms
             ) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,'pending',0,?9,?9,?9)
             ON CONFLICT(target_kind,target_id) DO UPDATE SET
               payload=excluded.payload,payload_version=excluded.payload_version,
               state=CASE
                 WHEN excluded.payload_version>goal_projection_outbox.payload_version THEN 'pending'
                 WHEN goal_projection_outbox.state='claimed' THEN 'claimed' ELSE 'pending' END,
               claimed_by=CASE
                 WHEN excluded.payload_version>goal_projection_outbox.payload_version THEN NULL
                 WHEN goal_projection_outbox.state='claimed'
                 THEN goal_projection_outbox.claimed_by ELSE NULL END,
               lease_until_ms=CASE
                 WHEN excluded.payload_version>goal_projection_outbox.payload_version THEN NULL
                 WHEN goal_projection_outbox.state='claimed'
                 THEN goal_projection_outbox.lease_until_ms ELSE NULL END,
               attempt=CASE
                 WHEN excluded.payload_version>goal_projection_outbox.payload_version THEN 0
                 WHEN goal_projection_outbox.state='claimed'
                 THEN goal_projection_outbox.attempt ELSE 0 END,
               not_before_ms=excluded.not_before_ms,last_reason_code=NULL,
               updated_at_ms=excluded.updated_at_ms
             WHERE excluded.payload_version>=goal_projection_outbox.payload_version",
            params![
                projection.target.as_str(),
                projection.target_id,
                projection.goal_id,
                projection.user_id,
                projection.organization_id,
                projection.goal_id,
                projection.payload,
                projection.payload_version,
                now_ms,
            ],
        )
        .map_err(db_error)?;
    prune_unclaimed_run_projections(transaction)?;
    Ok(())
}

/// Keep the durable Run summary backlog finite during a prolonged cloud outage.
///
/// Goal definitions remain until delivered, and claimed rows remain owned by the
/// active worker. Every other Run row is a replaceable summary, so retaining the
/// newest 512 is sufficient for eventual cloud convergence without letting local
/// admission accumulate unbounded storage.
fn prune_unclaimed_run_projections(transaction: &Transaction<'_>) -> Result<(), String> {
    transaction
        .execute(
            "DELETE FROM goal_projection_outbox
             WHERE (target_kind,target_id) IN (
               SELECT target_kind,target_id FROM (
                 SELECT target_kind,target_id FROM goal_projection_outbox
                 WHERE target_kind='run' AND state<>'claimed'
                 ORDER BY updated_at_ms DESC,target_id DESC
                 LIMIT -1 OFFSET 512
               )
             )",
            [],
        )
        .map_err(db_error)?;
    Ok(())
}

pub(crate) fn enqueue_goal_projection_in_transaction(
    transaction: &Transaction<'_>,
    goal: &GoalRecord,
    now_ms: i64,
) -> Result<bool, String> {
    if goal.organization_id.is_empty() {
        return Ok(false);
    }
    let payload = goal_payload(transaction, goal)?;
    let projection = PendingGoalProjection {
        target: GoalProjectionTarget::Goal,
        target_id: &goal.id,
        user_id: &goal.user_id,
        organization_id: &goal.organization_id,
        goal_id: &goal.id,
        payload: &payload,
        payload_version: goal.version,
    };
    enqueue(transaction, &projection, now_ms)?;
    Ok(true)
}

pub(crate) fn enqueue_goal_projection_by_id_in_transaction(
    transaction: &Transaction<'_>,
    user_id: &str,
    goal_id: &str,
    now_ms: i64,
) -> Result<bool, String> {
    let goal = read_goal_for_projection(transaction, user_id, goal_id)?
        .ok_or_else(|| "Goal is unavailable.".to_string())?;
    enqueue_goal_projection_in_transaction(transaction, &goal, now_ms)
}

pub(crate) fn enqueue_run_projection_in_transaction(
    transaction: &Transaction<'_>,
    run: &RunRecord,
    now_ms: i64,
) -> Result<bool, String> {
    if run.organization_id.is_empty() {
        return Ok(false);
    }
    let payload = run_payload(run)?;
    let projection = PendingGoalProjection {
        target: GoalProjectionTarget::Run,
        target_id: &run.id,
        user_id: &run.user_id,
        organization_id: &run.organization_id,
        goal_id: &run.goal_id,
        payload: &payload,
        payload_version: run.version,
    };
    enqueue(transaction, &projection, now_ms)?;
    Ok(true)
}

pub(crate) fn enqueue_run_projection_by_id_in_transaction(
    transaction: &Transaction<'_>,
    user_id: &str,
    run_id: &str,
    now_ms: i64,
) -> Result<bool, String> {
    let run = read_run_for_projection(transaction, user_id, run_id)?
        .ok_or_else(|| "Run is unavailable.".to_string())?;
    enqueue_run_projection_in_transaction(transaction, &run, now_ms)
}

/// Archive every live Goal owned by a repository and queue its deletion
/// snapshot before the repository itself is hidden from projection reads.
pub(crate) fn archive_repository_goals_and_enqueue_in_transaction(
    transaction: &Transaction<'_>,
    user_id: &str,
    repository_id: &str,
    now_ms: i64,
) -> Result<(), String> {
    let query = format!(
        "SELECT {GOAL_COLUMNS} FROM goals AS goal
         WHERE goal.user_id=?1 AND goal.repository_id=?2 AND goal.archived_at_ms IS NULL"
    );
    let goals = {
        let mut statement = transaction.prepare(&query).map_err(db_error)?;
        let rows = statement
            .query_map(params![user_id, repository_id], |row| row_to_goal(row, 0))
            .map_err(db_error)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(db_error)?
    };
    if goals.is_empty() {
        return Ok(());
    }
    transaction
        .execute(
            "UPDATE goals
             SET archived_at_ms=?1,updated_at_ms=?1,version=version+1
             WHERE user_id=?2 AND repository_id=?3 AND archived_at_ms IS NULL",
            params![now_ms, user_id, repository_id],
        )
        .map_err(db_error)?;
    for mut goal in goals {
        goal.archived_at_ms = Some(now_ms);
        goal.updated_at_ms = now_ms;
        goal.version += 1;
        enqueue_goal_projection_in_transaction(transaction, &goal, now_ms)?;
    }
    Ok(())
}

pub(super) fn read_run_for_projection(
    transaction: &Transaction<'_>,
    user_id: &str,
    run_id: &str,
) -> Result<Option<RunRecord>, String> {
    transaction
        .query_row(
            &format!("SELECT {RUN_COLUMNS} FROM runs AS run WHERE run.id=?1 AND run.user_id=?2"),
            params![run_id, user_id],
            |row| row_to_run(row, 0).map(|run| run.expect("selected Run exists")),
        )
        .optional()
        .map_err(db_error)
}

impl Store {
    /// Queue a complete Goal snapshot after a local mutation has committed.
    pub fn enqueue_goal_projection(
        &self,
        user_id: &str,
        goal_id: &str,
        now_ms: i64,
    ) -> Result<bool, String> {
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let queued =
            enqueue_goal_projection_by_id_in_transaction(&transaction, user_id, goal_id, now_ms)?;
        transaction.commit().map_err(db_error)?;
        Ok(queued)
    }

    /// Queue a complete Run summary after a local mutation has committed.
    pub fn enqueue_run_projection(
        &self,
        user_id: &str,
        run_id: &str,
        now_ms: i64,
    ) -> Result<bool, String> {
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let queued =
            enqueue_run_projection_by_id_in_transaction(&transaction, user_id, run_id, now_ms)?;
        transaction.commit().map_err(db_error)?;
        Ok(queued)
    }
}
