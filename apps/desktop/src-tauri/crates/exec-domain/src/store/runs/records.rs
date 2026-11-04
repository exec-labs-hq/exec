use rusqlite::{params, OptionalExtension, Row};

use super::super::{db_error, Store};
use super::{RunCursor, RunRecord, RunTrigger};
use crate::runs::{RunOutcome, RunPhase};

pub(crate) const RUN_COLUMNS: &str = "
  run.id,run.loop_id,run.user_id,run.organization_id,run.repository_id,run.attempt_no,
  run.trigger,run.thread_id,run.parent_conversation_id,run.phase,run.outcome,
  run.brief_snapshot,run.max_run_seconds,run.report_timestamp_ms,
  run.created_at_ms,run.updated_at_ms,run.version,
  run.scheduled_for_ms,run.deadline_at_ms,run.started_at_ms,run.ended_at_ms,run.loop_version,
  run.reseat_count,run.pursuit_id,run.verdict,run.verdict_summary";
const CURSOR_PREFIX: &str = "v1";
const CURSOR_ID_LIMIT: usize = 128;

pub(crate) fn parse_outcome(value: Option<String>) -> Result<Option<RunOutcome>, String> {
    value
        .map(|value| match value.as_str() {
            "succeeded" => Ok(RunOutcome::Succeeded),
            "failed" => Ok(RunOutcome::Failed),
            "stopped" => Ok(RunOutcome::Stopped),
            "time_limit_exceeded" => Ok(RunOutcome::TimeLimitExceeded),
            _ => Err("invalid Run outcome".to_string()),
        })
        .transpose()
}

fn invalid_value(error: String) -> rusqlite::Error {
    rusqlite::Error::FromSqlConversionFailure(0, rusqlite::types::Type::Text, error.into())
}

pub(crate) fn row_to_run(row: &Row<'_>, offset: usize) -> rusqlite::Result<Option<RunRecord>> {
    let id: Option<String> = row.get(offset)?;
    let Some(id) = id else {
        return Ok(None);
    };
    let trigger: String = row.get(offset + 6)?;
    let phase: String = row.get(offset + 9)?;
    let outcome: Option<String> = row.get(offset + 10)?;
    Ok(Some(RunRecord {
        id,
        loop_id: row.get(offset + 1)?,
        pursuit_id: row.get(offset + 23)?,
        verdict: row.get(offset + 24)?,
        verdict_summary: row.get(offset + 25)?,
        loop_version: row.get(offset + 21)?,
        user_id: row.get(offset + 2)?,
        organization_id: row.get(offset + 3)?,
        repository_id: row.get(offset + 4)?,
        attempt_no: row.get(offset + 5)?,
        trigger: RunTrigger::parse(&trigger).map_err(invalid_value)?,
        thread_id: row.get(offset + 7)?,
        parent_conversation_id: row.get(offset + 8)?,
        reseat_count: row.get(offset + 22)?,
        phase: RunPhase::parse(&phase).map_err(invalid_value)?,
        outcome: parse_outcome(outcome).map_err(invalid_value)?,
        brief_snapshot: row.get(offset + 11)?,
        max_run_seconds: row.get(offset + 12)?,
        report_timestamp_ms: row.get(offset + 13)?,
        created_at_ms: row.get(offset + 14)?,
        updated_at_ms: row.get(offset + 15)?,
        version: row.get(offset + 16)?,
        scheduled_for_ms: row.get(offset + 17)?,
        deadline_at_ms: row.get(offset + 18)?,
        started_at_ms: row.get(offset + 19)?,
        ended_at_ms: row.get(offset + 20)?,
    }))
}

impl RunCursor {
    pub fn encode(&self) -> String {
        format!("{CURSOR_PREFIX}:{}:{}", self.attempt_no, self.run_id)
    }

    pub fn decode(value: &str) -> Result<Self, String> {
        let invalid = || "Run cursor is malformed".to_string();
        let mut parts = value.splitn(3, ':');
        if parts.next() != Some(CURSOR_PREFIX) {
            return Err(invalid());
        }
        let attempt_no: i64 = parts
            .next()
            .ok_or_else(invalid)?
            .parse()
            .map_err(|_| invalid())?;
        let run_id = parts.next().ok_or_else(invalid)?;
        if attempt_no < 1 || run_id.is_empty() || run_id.len() > CURSOR_ID_LIMIT {
            return Err(invalid());
        }
        Ok(Self {
            attempt_no,
            run_id: run_id.to_string(),
        })
    }
}

impl Store {
    pub fn run(&self, user_id: &str, run_id: &str) -> Result<Option<RunRecord>, String> {
        self.lock_connection()?
            .query_row(
                &format!(
                    "SELECT {RUN_COLUMNS}
                     FROM runs AS run
                     LEFT JOIN repositories AS repository
                       ON repository.id=run.repository_id
                      AND repository.user_id=run.user_id
                      AND repository.deleted_at IS NULL
                     WHERE run.id=?1 AND run.user_id=?2
                       AND (repository.id IS NOT NULL OR (
                         run.repository_id IS NULL AND run.trigger='chat' AND EXISTS(
                           SELECT 1 FROM threads AS thread
                           JOIN conversations AS parent ON parent.id=run.parent_conversation_id
                             AND parent.thread_id=thread.id AND parent.user_id=thread.user_id
                             AND parent.purpose='personal' AND parent.deleted_at IS NULL
                           WHERE thread.id=run.thread_id AND thread.user_id=run.user_id
                             AND thread.kind='task' AND thread.repository_id IS NULL
                             AND thread.state='active' AND thread.deleted_at IS NULL)))"
                ),
                params![run_id, user_id],
                |row| row_to_run(row, 0).map(|record| record.expect("selected Run exists")),
            )
            .optional()
            .map_err(db_error)
    }
}
