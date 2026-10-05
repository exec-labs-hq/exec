use rusqlite::{params, Transaction, TransactionBehavior};

use super::super::{db_error, Store};
use super::records::parse_outcome;
use super::{OpenRunCondition, PausedCondition, RunNotice, RunRecord};
use crate::loops::failure::PauseCode;
use crate::runs::{RunOutcome, RunPhase};

const NOTICE_LIMIT: i64 = 20;
/// Conditions read per page, and the most one reconcile will hold. Past the
/// cap the read fails, because a partial list must never reach a reconcile
/// that resolves what it does not mention.
const CONDITION_PAGE: i64 = 200;
const CONDITION_CAP: usize = 5_000;
const ORGANIZATION_CAP: usize = 100;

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
        loop_id: row.get(2)?,
        organization_id: row.get(3)?,
        repository_id: row.get(4)?,
        loop_title: row.get(5)?,
        phase: RunPhase::parse(&phase).map_err(parse_error)?,
        outcome: parse_outcome(outcome).map_err(parse_error)?,
    })
}

fn paused_condition(row: &rusqlite::Row<'_>) -> rusqlite::Result<Option<PausedCondition>> {
    let pursuit_id: Option<String> = row.get(8)?;
    let code: Option<String> = row.get(9)?;
    let issue: Option<String> = row.get(10)?;
    let (Some(pursuit_id), Some(code), Some(issue)) = (pursuit_id, code, issue) else {
        return Ok(None);
    };
    // A code this build does not know is shown through the legacy row instead
    // of failing the whole reconcile.
    Ok(PauseCode::parse(&code).map(|code| PausedCondition {
        pursuit_id,
        code,
        issue,
    }))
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
        loop_id: row.get(2)?,
        repository_id: row.get(3)?,
        loop_title: row.get(4)?,
        phase: RunPhase::parse(&phase).map_err(parse_error)?,
        outcome: parse_outcome(outcome).map_err(parse_error)?,
        occurred_at_ms: row.get(7)?,
        pause: paused_condition(row)?,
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
                    "SELECT effect.run_id,effect.run_version,run.loop_id,run.organization_id,
                            run.repository_id,lp.name,run.phase,run.outcome
                     FROM run_notification_effects AS effect
                     JOIN runs AS run ON run.id=effect.run_id
                     JOIN loops AS lp ON lp.id=run.loop_id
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
                "SELECT run.organization_id,run.id,run.loop_id,run.repository_id,lp.name,
                        run.phase,run.outcome,COALESCE(run.ended_at_ms,run.updated_at_ms),
                        run.pursuit_id,run.pause_code,run.pause_summary
                 FROM runs AS run
                 JOIN loops AS lp ON lp.id=run.loop_id
                 WHERE run.user_id=?1 AND run.acknowledged_at_ms IS NULL
                   AND (run.phase='needs_human'
                     OR (run.phase='settled' AND run.outcome IN ('failed','time_limit_exceeded')))
                   AND run.id > ?2
                 ORDER BY run.id LIMIT ?3",
            )
            .map_err(db_error)?;
        let mut all: Vec<OpenRunCondition> = Vec::new();
        let mut after = String::new();
        loop {
            let page = statement
                .query_map(params![user_id, after, CONDITION_PAGE], condition_from_row)
                .map_err(db_error)?
                .collect::<rusqlite::Result<Vec<_>>>()
                .map_err(db_error)?;
            let full = page.len() as i64 == CONDITION_PAGE;
            if let Some(last) = page.last() {
                after = last.run_id.clone();
            }
            all.extend(page);
            if all.len() > CONDITION_CAP {
                return Err("Too many open Run conditions to reconcile.".to_string());
            }
            if !full {
                return Ok(all);
            }
        }
    }

    /// List every organization partition that holds this user's Loop Runs,
    /// including the local partition `""`, so an empty answer for each closes
    /// its last row. Fails past the cap instead of returning a partial list.
    pub fn run_organizations(&self, user_id: &str) -> Result<Vec<String>, String> {
        let connection = self.lock_connection()?;
        let mut statement = connection
            .prepare(
                "SELECT DISTINCT organization_id FROM runs
                 WHERE user_id=?1 AND loop_id IS NOT NULL ORDER BY organization_id LIMIT ?2",
            )
            .map_err(db_error)?;
        let rows = statement
            .query_map(params![user_id, ORGANIZATION_CAP as i64 + 1], |row| {
                row.get(0)
            })
            .map_err(db_error)?;
        let found = rows
            .collect::<rusqlite::Result<Vec<String>>>()
            .map_err(db_error)?;
        if found.len() > ORGANIZATION_CAP {
            return Err("Too many organizations to reconcile.".to_string());
        }
        Ok(found)
    }
}
