//! Loads the facts behind `derive` and runs them through it, so no screen ever
//! computes processing state on its own.
use exec_memory_protocol::{
    ChatProcessing, ChatProcessingState, MemoryProtocolError, ProcessingChat,
};
use rusqlite::{params_from_iter, Connection, Row};

use super::derive::{derive, ChatFacts, HoldFacts, JobFacts};
use crate::curation::holds::HoldKind;

/// A chat's one unfinished attempt is unique by the `idx_sync_queue_active_curate`
/// index, which has exactly these statuses, so the join cannot duplicate rows.
const SELECT_CHATS: &str = "SELECT t.id, t.native_session_id, t.harness_id, t.project_id,
        t.judged_at, t.judgement_json, t.last_event_at, t.processing_hold, t.processing_hold_code,
        q.status, q.stage, q.completed_units, q.total_units, q.blocked_reason,
        q.diagnostic_code, q.not_before
     FROM trajectories t
     LEFT JOIN sync_queue q ON q.subject_id = t.id AND q.work_kind = 'curate_trajectory'
          AND q.status IN ('queued', 'leased', 'running', 'blocked')";

const ACTIVE_STATUSES: &str = "'queued', 'leased', 'running', 'blocked'";

pub fn for_ids(
    conn: &Connection,
    trajectory_ids: &[String],
    now: i64,
) -> Result<Vec<ChatProcessing>, MemoryProtocolError> {
    Ok(chats_for_ids(conn, trajectory_ids, now)?
        .into_iter()
        .map(|chat| chat.processing)
        .collect())
}

pub fn chats_for_ids(
    conn: &Connection,
    trajectory_ids: &[String],
    now: i64,
) -> Result<Vec<ProcessingChat>, MemoryProtocolError> {
    if trajectory_ids.is_empty() {
        return Ok(Vec::new());
    }
    let placeholders = vec!["?"; trajectory_ids.len()].join(",");
    load(
        conn,
        &format!("{SELECT_CHATS} WHERE t.id IN ({placeholders})"),
        trajectory_ids,
        now,
    )
}

/// Chats a person may want to see: every unfinished attempt and failure, then the
/// chats waiting for the automatic schedule. Attention comes first, then running,
/// then waiting, newest first within each.
pub struct Work {
    pub chats: Vec<ProcessingChat>,
    /// Chats that did not fit in `limit`.
    pub more: usize,
}

pub fn needing_work(
    conn: &Connection,
    project_id: Option<&str>,
    limit: usize,
    now: i64,
) -> Result<Work, MemoryProtocolError> {
    let sql = format!(
        "WITH work(id) AS (
            SELECT subject_id FROM sync_queue
              WHERE work_kind = 'curate_trajectory' AND status IN ({ACTIVE_STATUSES})
            UNION SELECT id FROM trajectories WHERE processing_hold = 'failed')
         {SELECT_CHATS}
         WHERE t.id IN (SELECT id FROM work) AND (?1 IS NULL OR t.project_id = ?1)
         ORDER BY COALESCE(q.updated_at, t.processing_hold_at, 0) DESC, t.id"
    );
    let mut chats = load(conn, &sql, &[project_id.map(str::to_string)], now)?;
    // The sort is stable, so recency still orders chats within a rank.
    chats.sort_by_key(|chat| attention_rank(chat.processing.state));
    let started = chats.len();
    chats.truncate(limit);
    let room = limit - chats.len();
    let (unqueued, unqueued_total) = unqueued_chats(conn, project_id, room, now)?;
    let more = started.saturating_sub(limit) + unqueued_total - unqueued.len();
    chats.extend(unqueued);
    Ok(Work { chats, more })
}

/// Chats nothing has judged yet and no attempt is queued for, newest first. They are
/// served by the index on unjudged chats, so this stays cheap however many chats exist.
fn unqueued_chats(
    conn: &Connection,
    project_id: Option<&str>,
    limit: usize,
    now: i64,
) -> Result<(Vec<ProcessingChat>, usize), MemoryProtocolError> {
    const UNQUEUED: &str = "t.judged_at IS NULL AND t.judged_fingerprint IS NULL
         AND t.processing_hold IS NULL AND t.last_event_at IS NOT NULL AND q.id IS NULL
         AND (?1 IS NULL OR t.project_id = ?1)";
    let total: i64 = conn
        .query_row(
            &format!(
                "SELECT COUNT(*) FROM trajectories t
                 LEFT JOIN sync_queue q ON q.subject_id = t.id AND q.work_kind = 'curate_trajectory'
                      AND q.status IN ({ACTIVE_STATUSES})
                 WHERE {UNQUEUED}"
            ),
            [project_id],
            |row| row.get(0),
        )
        .map_err(internal)?;
    if limit == 0 {
        return Ok((Vec::new(), total.max(0) as usize));
    }
    let chats = load(
        conn,
        &format!(
            "{SELECT_CHATS} WHERE {UNQUEUED} ORDER BY t.last_event_at DESC, t.id LIMIT {limit}"
        ),
        &[project_id.map(str::to_string)],
        now,
    )?;
    Ok((chats, total.max(0) as usize))
}

/// The latest finished chats, newest first.
pub fn recently_done(
    conn: &Connection,
    project_id: Option<&str>,
    limit: usize,
    now: i64,
) -> Result<Vec<ProcessingChat>, MemoryProtocolError> {
    if limit == 0 {
        return Ok(Vec::new());
    }
    load(
        conn,
        &format!(
            "{SELECT_CHATS}
             WHERE t.judged_at IS NOT NULL AND t.processing_hold IS NULL AND q.id IS NULL
               AND (?1 IS NULL OR t.project_id = ?1)
             ORDER BY t.judged_at DESC, t.id DESC LIMIT {limit}"
        ),
        &[project_id.map(str::to_string)],
        now,
    )
}

fn attention_rank(state: ChatProcessingState) -> u8 {
    match state {
        ChatProcessingState::NeedsYou | ChatProcessingState::CouldntFinish => 0,
        ChatProcessingState::Processing => 1,
        _ => 2,
    }
}

fn load<P: rusqlite::ToSql>(
    conn: &Connection,
    sql: &str,
    params: &[P],
    now: i64,
) -> Result<Vec<ProcessingChat>, MemoryProtocolError> {
    let mut statement = conn.prepare(sql).map_err(internal)?;
    let rows = statement
        .query_map(params_from_iter(params), |row| read_chat(row, now))
        .map_err(internal)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(internal)
}

fn read_chat(row: &Row<'_>, now: i64) -> rusqlite::Result<ProcessingChat> {
    let hold = row
        .get::<_, Option<String>>(7)?
        .and_then(|kind| HoldKind::parse(&kind))
        .map(|kind| -> rusqlite::Result<HoldFacts> {
            Ok(HoldFacts {
                kind,
                code: row.get(8)?,
            })
        })
        .transpose()?;
    let job = row
        .get::<_, Option<String>>(9)?
        .map(|status| -> rusqlite::Result<JobFacts> {
            Ok(JobFacts {
                status,
                stage: row.get(10)?,
                completed_units: row.get(11)?,
                total_units: row.get(12)?,
                blocked_reason: row.get(13)?,
                diagnostic_code: row.get(14)?,
                not_before: row.get(15)?,
            })
        })
        .transpose()?;
    let facts = ChatFacts {
        trajectory_id: row.get(0)?,
        judged_at: row.get(4)?,
        judgement: row
            .get::<_, Option<String>>(5)?
            .and_then(|json| serde_json::from_str(&json).ok()),
        last_event_at: row.get(6)?,
        hold,
        job,
    };
    Ok(ProcessingChat {
        native_session_id: row.get(1)?,
        harness_id: row.get(2)?,
        project_id: row.get(3)?,
        processing: derive(&facts, now),
    })
}

fn internal(error: rusqlite::Error) -> MemoryProtocolError {
    MemoryProtocolError::Internal(error.to_string())
}
