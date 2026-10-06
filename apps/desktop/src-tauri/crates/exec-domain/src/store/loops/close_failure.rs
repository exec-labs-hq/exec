//! One finite cleanup budget per daemon lifetime, without changing reported work.
use super::events::append_event;
use super::pause_notice::{pause_notification, PausedRun};
use crate::loops::failure::{PauseCode, PauseFacts};
use crate::store::{db_error, notifications::upsert_within, Store};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};

pub(crate) const PRIVATE_BUDGET: &str = "private_close_budget";
const MAX_CLOSE_ATTEMPTS: i64 = 5;

fn budget(text: &str) -> Result<(i64, bool), String> {
    let confirmed = text.ends_with(":confirmed");
    let count = text.strip_suffix(":confirmed").unwrap_or(text);
    let attempts = match count {
        "1" => 1,
        "2" => 2,
        "3" => 3,
        "4" => 4,
        "5" => 5,
        _ => return Err("Saved agent stop progress is unavailable.".into()),
    };
    Ok((attempts, confirmed))
}

pub(crate) enum CloseAttempt {
    Untracked,
    Reserved,
    Exhausted,
    Confirmed,
}

struct Target {
    run: String,
    pursuit: String,
    loop_id: String,
    name: String,
    repository: String,
}

fn target(db: &Connection, user: &str, key: &str) -> Result<Option<Target>, String> {
    db.query_row(
        "SELECT run.id,run.pursuit_id,lp.id,lp.name,run.repository_id
         FROM agent_start_requests request
         JOIN conversations conversation ON conversation.id=request.conversation_id
           AND conversation.user_id=request.user_id AND conversation.thread_id=request.thread_id
         JOIN threads thread ON thread.id=conversation.thread_id AND thread.user_id=request.user_id
           AND thread.repository_id=request.repository_id
         JOIN runs run ON run.parent_conversation_id=conversation.id AND run.user_id=request.user_id
           AND run.thread_id=thread.id AND run.repository_id=request.repository_id
         JOIN loops lp ON lp.id=run.loop_id AND lp.user_id=run.user_id AND lp.repository_id=run.repository_id
         JOIN repositories repo ON repo.id=lp.repository_id AND repo.user_id=lp.user_id
         WHERE request.idempotency_key=?1 AND request.user_id=?2
           AND request.stop_requested_at_ms IS NOT NULL AND request.closed_at_ms IS NULL
           AND run.pursuit_id IS NOT NULL",
        params![key,user], |row| Ok(Target { run: row.get(0)?, pursuit: row.get(1)?,
            loop_id: row.get(2)?, name: row.get(3)?, repository: row.get(4)? }),
    ).optional().map_err(db_error)
}

impl Store {
    /// Reserve before IO. An uncertain attempt consumes this epoch's budget.
    pub(crate) fn reserve_loop_close(
        &self,
        user: &str,
        key: &str,
        epoch: &str,
        now: i64,
    ) -> Result<CloseAttempt, String> {
        let mut db = self.lock_connection()?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let Some(target) = target(&tx, user, key)? else {
            return Ok(CloseAttempt::Untracked);
        };
        let saved: Option<(String, String)> = tx
            .query_row(
                "SELECT code,text FROM loop_run_events WHERE run_id=?1 AND kind=?2",
                params![target.run, PRIVATE_BUDGET],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .map_err(db_error)?;
        let saved = saved
            .map(|(epoch, text)| {
                budget(&text).map(|(attempts, confirmed)| (epoch, attempts, confirmed))
            })
            .transpose()?;
        match saved {
            Some((_, _, true)) => return Ok(CloseAttempt::Confirmed),
            Some((saved, attempts, false)) if saved == epoch => {
                if !(1..=MAX_CLOSE_ATTEMPTS).contains(&attempts) {
                    return Err("Saved agent stop progress is unavailable.".into());
                }
                if attempts == MAX_CLOSE_ATTEMPTS {
                    return Ok(CloseAttempt::Exhausted);
                }
                tx.execute(
                    "UPDATE loop_run_events SET text=?3 WHERE run_id=?1 AND kind=?2",
                    params![target.run, PRIVATE_BUDGET, (attempts + 1).to_string()],
                )
                .map_err(db_error)?;
            }
            _ => {
                // Only the current epoch's counter is needed. A restarted daemon
                // gets another five attempts to confirm old sessions are absent.
                tx.execute(
                    "DELETE FROM loop_run_events WHERE run_id=?1 AND kind=?2",
                    params![target.run, PRIVATE_BUDGET],
                )
                .map_err(db_error)?;
                append_event(&tx, &target.run, PRIVATE_BUDGET, Some(epoch), "1", now)?;
            }
        }
        tx.commit().map_err(db_error)?;
        Ok(CloseAttempt::Reserved)
    }

    /// This is acknowledgement evidence from successful native IO, never a
    /// guess from conversation state. Restart can finish only the DB effects.
    pub(crate) fn confirm_loop_close(
        &self,
        user: &str,
        key: &str,
        epoch: &str,
    ) -> Result<(), String> {
        let db = self.lock_connection()?;
        let Some(target) = target(&db, user, key)? else {
            return Ok(());
        };
        let (saved_epoch, text): (String, String) = db
            .query_row(
                "SELECT code,text FROM loop_run_events WHERE run_id=?1 AND kind=?2",
                params![target.run, PRIVATE_BUDGET],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .map_err(db_error)?;
        let (attempts, confirmed) = budget(&text)?;
        if saved_epoch != epoch && !confirmed {
            return Err("Saved agent stop confirmation is unavailable.".into());
        }
        let changed = db
            .execute(
                "UPDATE loop_run_events SET text=?3 WHERE run_id=?1 AND kind=?2",
                params![target.run, PRIVATE_BUDGET, format!("{attempts}:confirmed")],
            )
            .map_err(db_error)?;
        if changed != 1 {
            return Err("Saved agent stop confirmation is unavailable.".into());
        }
        Ok(())
    }

    /// Failed persistence can retry after exhaustion without another native call.
    pub(crate) fn record_loop_close_failure(
        &self,
        user: &str,
        key: &str,
        epoch: &str,
        now: i64,
    ) -> Result<(), String> {
        let mut db = self.lock_connection()?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let Some(target) = target(&tx, user, key)? else {
            return Ok(());
        };
        let exhausted: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM loop_run_events WHERE run_id=?1 AND kind=?2 AND code=?3 AND text='5')",
            params![target.run,PRIVATE_BUDGET,epoch], |row| row.get(0),
        ).map_err(db_error)?;
        if !exhausted {
            return Ok(());
        }
        let first: Option<i64> = tx.query_row(
            "SELECT at_ms FROM loop_run_events WHERE run_id=?1 AND kind='note' AND code='close_failed' ORDER BY seq LIMIT 1",
            [&target.run], |row| row.get(0),
        ).optional().map_err(db_error)?;
        let issue = PauseCode::CloseFailed
            .copy(&PauseFacts::default(), None)
            .issue;
        if first.is_none() {
            append_event(&tx, &target.run, "note", Some("close_failed"), &issue, now)?;
        }
        let write = pause_notification(&PausedRun {
            loop_id: &target.loop_id,
            loop_name: &target.name,
            repository_id: &target.repository,
            pursuit_id: &target.pursuit,
            run_id: &target.run,
            code: PauseCode::CloseFailed,
            issue: &issue,
            occurred_at_ms: first.unwrap_or(now),
        });
        upsert_within(&tx, user, "", &write, now)?;
        tx.commit().map_err(db_error)
    }
}
