use rusqlite::{params, Transaction, TransactionBehavior};

use super::super::{db_error, Store};
use super::runs::{parse_outcome, parse_phase};
use super::{OpenRunCondition, RunNotice, RunRecord};
use crate::goal::{RunOutcome, RunPhase};

const NOTICE_LIMIT: i64 = 20;
const CONDITION_LIMIT: i64 = 200;

fn notification_eligible(run: &RunRecord) -> bool {
    run.phase == RunPhase::NeedsHuman
        || (run.phase == RunPhase::Settled
            && matches!(
                run.outcome,
                Some(RunOutcome::Failed | RunOutcome::TimeLimitExceeded)
            ))
}

pub(super) fn enqueue_run_notification(
    transaction: &Transaction<'_>,
    run: &RunRecord,
    now_ms: i64,
) -> Result<(), String> {
    if !notification_eligible(run) {
        return Ok(());
    }
    transaction
        .execute(
            "INSERT INTO run_notification_effects(run_id,run_version,state,available_at_ms)
             VALUES(?1,?2,'pending',?3) ON CONFLICT DO NOTHING",
            params![&run.id, run.version, now_ms],
        )
        .map_err(db_error)?;
    Ok(())
}

fn notice_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<RunNotice> {
    let parse_error = |error: String| {
        rusqlite::Error::FromSqlConversionFailure(0, rusqlite::types::Type::Text, error.into())
    };
    let phase: String = row.get(6)?;
    let outcome: Option<String> = row.get(7)?;
    Ok(RunNotice {
        run_id: row.get(0)?,
        run_version: row.get(1)?,
        goal_id: row.get(2)?,
        organization_id: row.get(3)?,
        repository_id: row.get(4)?,
        goal_title: row.get(5)?,
        phase: parse_phase(&phase).map_err(parse_error)?,
        outcome: parse_outcome(outcome).map_err(parse_error)?,
    })
}

fn condition_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<OpenRunCondition> {
    let parse_error = |error: String| {
        rusqlite::Error::FromSqlConversionFailure(0, rusqlite::types::Type::Text, error.into())
    };
    let phase: String = row.get(5)?;
    let outcome: Option<String> = row.get(6)?;
    Ok(OpenRunCondition {
        organization_id: row.get(0)?,
        run_id: row.get(1)?,
        goal_id: row.get(2)?,
        repository_id: row.get(3)?,
        goal_title: row.get(4)?,
        phase: parse_phase(&phase).map_err(parse_error)?,
        outcome: parse_outcome(outcome).map_err(parse_error)?,
        occurred_at_ms: row.get(7)?,
    })
}

impl Store {
    /// Claim ready notification effects before any operating-system delivery.
    pub fn claim_run_notifications(
        &self,
        user_id: &str,
        now_ms: i64,
    ) -> Result<Vec<RunNotice>, String> {
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let notices = {
            let mut statement = transaction
                .prepare(
                    "SELECT effect.run_id,effect.run_version,run.goal_id,run.organization_id,
                            run.repository_id,goal.title,run.phase,run.outcome
                     FROM run_notification_effects AS effect
                     JOIN runs AS run ON run.id=effect.run_id
                     JOIN goals AS goal ON goal.id=run.goal_id
                     WHERE effect.state='pending' AND effect.available_at_ms<=?1
                       AND run.user_id=?2
                     ORDER BY effect.available_at_ms,effect.run_id LIMIT ?3",
                )
                .map_err(db_error)?;
            let rows = statement
                .query_map(params![now_ms, user_id, NOTICE_LIMIT], notice_from_row)
                .map_err(db_error)?;
            rows.collect::<rusqlite::Result<Vec<_>>>()
                .map_err(db_error)?
        };
        for notice in &notices {
            transaction
                .execute(
                    "UPDATE run_notification_effects SET state='attempted',attempted_at_ms=?3
                     WHERE run_id=?1 AND run_version=?2 AND state='pending'",
                    params![&notice.run_id, notice.run_version, now_ms],
                )
                .map_err(db_error)?;
        }
        transaction.commit().map_err(db_error)?;
        Ok(notices)
    }

    /// Read every unresolved Run condition owned by this user.
    pub fn open_run_conditions(&self, user_id: &str) -> Result<Vec<OpenRunCondition>, String> {
        let connection = self.lock_connection()?;
        let mut statement = connection
            .prepare(
                "SELECT run.organization_id,run.id,run.goal_id,run.repository_id,goal.title,
                        run.phase,run.outcome,COALESCE(run.ended_at_ms,run.updated_at_ms)
                 FROM runs AS run
                 JOIN goals AS goal ON goal.id=run.goal_id
                 WHERE run.user_id=?1 AND run.acknowledged_at_ms IS NULL
                   AND (run.phase='needs_human'
                     OR (run.phase='settled' AND run.outcome IN ('failed','time_limit_exceeded')))
                 ORDER BY run.updated_at_ms DESC,run.id DESC LIMIT ?2",
            )
            .map_err(db_error)?;
        let rows = statement
            .query_map(params![user_id, CONDITION_LIMIT], condition_from_row)
            .map_err(db_error)?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(db_error)
    }

    /// Acknowledge a condition without altering the Run's durable outcome.
    pub fn acknowledge_run_condition(
        &self,
        user_id: &str,
        run_id: &str,
        now_ms: i64,
    ) -> Result<(), String> {
        self.lock_connection()?
            .execute(
                "UPDATE runs SET acknowledged_at_ms=?3
                 WHERE id=?1 AND user_id=?2 AND acknowledged_at_ms IS NULL
                   AND (phase='needs_human'
                     OR (phase='settled' AND outcome IN ('failed','time_limit_exceeded')))",
                params![run_id, user_id, now_ms],
            )
            .map_err(db_error)?;
        Ok(())
    }

    /// List organizations which currently own locally visible Goal Runs.
    pub fn run_organizations(&self, user_id: &str) -> Result<Vec<String>, String> {
        let connection = self.lock_connection()?;
        let mut statement = connection
            .prepare(
                "SELECT DISTINCT organization_id FROM runs
                 WHERE user_id=?1 AND organization_id<>'' ORDER BY organization_id LIMIT 100",
            )
            .map_err(db_error)?;
        let rows = statement
            .query_map([user_id], |row| row.get(0))
            .map_err(db_error)?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(db_error)
    }
}
