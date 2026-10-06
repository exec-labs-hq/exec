//! Cleanup conditions outlive a tombstoned project until its exact stop closes.
use super::{OpenRunCondition, PausedCondition};
use crate::loops::failure::{PauseCode, PauseFacts};
use crate::runs::RunPhase;
use crate::store::db_error;
use rusqlite::{params, Connection};

pub(super) fn pending(db: &Connection, user: &str) -> Result<Vec<OpenRunCondition>, String> {
    let mut statement = db.prepare(
        "SELECT run.organization_id,run.id,lp.id,run.repository_id,lp.name,run.pursuit_id,MIN(event.at_ms),run.phase,run.outcome
         FROM loop_run_events event JOIN runs run ON run.id=event.run_id
         JOIN loops lp ON lp.id=run.loop_id AND lp.user_id=run.user_id AND lp.repository_id=run.repository_id
         JOIN repositories repo ON repo.id=lp.repository_id AND repo.user_id=lp.user_id
         JOIN agent_start_requests request ON request.conversation_id=run.parent_conversation_id
           AND request.user_id=run.user_id AND request.thread_id=run.thread_id AND request.repository_id=run.repository_id
         JOIN conversations conversation ON conversation.id=request.conversation_id
           AND conversation.user_id=request.user_id AND conversation.thread_id=request.thread_id
         JOIN threads thread ON thread.id=conversation.thread_id AND thread.user_id=request.user_id
           AND thread.repository_id=run.repository_id
         WHERE run.user_id=?1 AND run.pursuit_id IS NOT NULL AND event.kind='note' AND event.code='close_failed'
           AND request.stop_requested_at_ms IS NOT NULL AND request.closed_at_ms IS NULL
           AND run.id>?2 GROUP BY run.id ORDER BY run.id LIMIT 200"
    ).map_err(db_error)?;
    let mut all = Vec::new();
    let mut after = String::new();
    loop {
        let rows = statement
            .query_map(params![user, after], |row| {
                let invalid = |error: String| {
                    rusqlite::Error::FromSqlConversionFailure(
                        0,
                        rusqlite::types::Type::Text,
                        error.into(),
                    )
                };
                Ok(OpenRunCondition {
                    organization_id: row.get(0)?,
                    run_id: row.get(1)?,
                    loop_id: row.get(2)?,
                    repository_id: row.get(3)?,
                    loop_title: row.get(4)?,
                    phase: RunPhase::parse(&row.get::<_, String>(7)?).map_err(invalid)?,
                    outcome: super::super::runs::parse_outcome(row.get(8)?).map_err(invalid)?,
                    occurred_at_ms: row.get(6)?,
                    pause: Some(PausedCondition {
                        pursuit_id: row.get(5)?,
                        code: PauseCode::CloseFailed,
                        issue: PauseCode::CloseFailed
                            .copy(&PauseFacts::default(), None)
                            .issue,
                    }),
                })
            })
            .map_err(db_error)?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(db_error)?;
        let full = rows.len() == 200;
        if let Some(last) = rows.last() {
            after = last.run_id.clone();
        }
        all.extend(rows);
        if all.len() > 5000 {
            return Err("Too many open Run conditions to reconcile.".into());
        }
        if !full {
            return Ok(all);
        }
    }
}
