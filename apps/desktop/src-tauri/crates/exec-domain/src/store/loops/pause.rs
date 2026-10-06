//! The one path by which a pursuit pauses.
//!
//! Every cause calls [`Store::pause_pursuit`], so no cause can forget a step:
//! one immediate transaction closes child admission, settles the Run, pauses
//! the schedule, writes the timeline event, and writes the inbox row. Either
//! all of it is committed or none of it is.

use rusqlite::{params, OptionalExtension, TransactionBehavior};

use super::super::notifications::upsert_within;
use super::super::{db_error, Store};
use super::events::append_event;
use super::pause_notice::{pause_notification, PausedRun};
use crate::loops::failure::{PauseCode, PauseFacts, PAUSE_DETAIL_CHARS};
use crate::loops::sanitize::sanitize_error;

/// What a pause did, so the caller can finish the work that follows a commit.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PauseOutcome {
    pub run_id: String,
    pub loop_id: String,
    pub pursuit_id: String,
    pub thread_id: Option<String>,
    pub conversation_id: Option<String>,
    /// False when the Run had already paused or settled: the first reason wins
    /// and a later cause is only a timeline event.
    pub newly_paused: bool,
}

struct Target {
    loop_id: String,
    loop_name: String,
    repository_id: String,
    pursuit_id: String,
    thread_id: Option<String>,
    conversation_id: Option<String>,
    phase: String,
    pause_code: Option<String>,
    schedule_state: Option<String>,
    pause_source: Option<String>,
}

impl Store {
    /// Pause the pursuit that `run_id` belongs to, for one observed cause.
    pub fn pause_pursuit(
        &self,
        user_id: &str,
        run_id: &str,
        code: PauseCode,
        facts: &PauseFacts,
        home: Option<&str>,
        now_ms: i64,
    ) -> Result<PauseOutcome, String> {
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let outcome = pause_run(&transaction, user_id, run_id, code, facts, home, now_ms)?;
        transaction.commit().map_err(db_error)?;
        Ok(outcome)
    }
}

/// The body of a pause, inside the caller's immediate transaction, so a
/// settlement that fails a Run for another reason pauses it the same way.
pub(in crate::store) fn pause_run(
    transaction: &rusqlite::Transaction<'_>,
    user_id: &str,
    run_id: &str,
    code: PauseCode,
    facts: &PauseFacts,
    home: Option<&str>,
    now_ms: i64,
) -> Result<PauseOutcome, String> {
    let env_home = std::env::var("HOME").ok();
    let home = home.or(env_home.as_deref());
    let copy = code.copy(facts, home);
    let detail = facts
        .error
        .as_deref()
        .map(|error| sanitize_error(error, home, PAUSE_DETAIL_CHARS))
        .unwrap_or_else(|| copy.issue.clone());
    let target: Option<Target> = transaction
        .query_row(
            "SELECT lp.id,lp.name,run.repository_id,run.pursuit_id,run.thread_id,
                    run.parent_conversation_id,run.phase,run.pause_code,
                    lp.schedule_state,lp.pause_source
             FROM runs AS run JOIN loops AS lp ON lp.id=run.loop_id
             WHERE run.id=?1 AND run.user_id=?2 AND run.pursuit_id IS NOT NULL",
            params![run_id, user_id],
            |row| {
                Ok(Target {
                    loop_id: row.get(0)?,
                    loop_name: row.get(1)?,
                    repository_id: row.get(2)?,
                    pursuit_id: row.get(3)?,
                    thread_id: row.get(4)?,
                    conversation_id: row.get(5)?,
                    phase: row.get(6)?,
                    pause_code: row.get(7)?,
                    schedule_state: row.get(8)?,
                    pause_source: row.get(9)?,
                })
            },
        )
        .optional()
        .map_err(db_error)?;
    let Some(target) = target else {
        return Err("Run is unavailable.".to_string());
    };
    let outcome = |newly_paused| PauseOutcome {
        run_id: run_id.to_string(),
        loop_id: target.loop_id.clone(),
        pursuit_id: target.pursuit_id.clone(),
        thread_id: target.thread_id.clone(),
        conversation_id: target.conversation_id.clone(),
        newly_paused,
    };
    if target.phase == "settled" {
        // Settled by a pause: the first reason wins. Settled any other way
        // (achieved, stopped): there is nothing left to pause.
        if target.pause_code.is_some() {
            append_event(
                transaction,
                run_id,
                "note",
                Some(code.as_str()),
                &copy.issue,
                now_ms,
            )?;
        }
        return Ok(outcome(false));
    }
    transaction
        .execute(
            "UPDATE run_jobs SET state='cancelled',claimed_by=NULL,lease_until_ms=NULL,updated_at_ms=?2
             WHERE run_id=?1 AND state IN ('queued','claimed')",
            params![run_id, now_ms],
        )
        .map_err(db_error)?;
    transaction
        .execute(
            "UPDATE runs SET phase='settled',outcome=?3,ended_at_ms=?2,
                 children_closed_at_ms=COALESCE(children_closed_at_ms,?2),
                 pause_code=?4,pause_summary=?5,pause_detail=?6,
                 version=version+1,updated_at_ms=?2
             WHERE id=?1 AND phase<>'settled'",
            params![
                run_id,
                now_ms,
                if code.is_time_limit() {
                    "time_limit_exceeded"
                } else {
                    "failed"
                },
                code.as_str(),
                copy.issue,
                detail,
            ],
        )
        .map_err(db_error)?;
    pause_schedule(transaction, &target, code, now_ms)?;
    append_event(
        transaction,
        run_id,
        "pause",
        Some(code.as_str()),
        &copy.issue,
        now_ms,
    )?;
    let write = pause_notification(&PausedRun {
        loop_id: &target.loop_id,
        loop_name: &target.loop_name,
        repository_id: &target.repository_id,
        pursuit_id: &target.pursuit_id,
        run_id,
        code,
        issue: &copy.issue,
        occurred_at_ms: now_ms,
    });
    upsert_within(transaction, user_id, "", &write, now_ms)?;
    Ok(outcome(true))
}

/// An active schedule becomes system-paused. A hand pause and an existing
/// system pause are left exactly as they are.
fn pause_schedule(
    transaction: &rusqlite::Transaction<'_>,
    target: &Target,
    code: PauseCode,
    now_ms: i64,
) -> Result<(), String> {
    if target.schedule_state.as_deref() != Some("enabled") || target.pause_source.is_some() {
        return Ok(());
    }
    transaction
        .execute(
            "UPDATE loops SET schedule_state='paused',next_due_at_ms=NULL,pause_source='system',
                 pause_reason=?2,paused_pursuit_id=?3,version=version+1,updated_at_ms=?4
             WHERE id=?1 AND schedule_state='enabled' AND pause_source IS NULL",
            params![target.loop_id, code.as_str(), target.pursuit_id, now_ms],
        )
        .map_err(db_error)?;
    Ok(())
}
