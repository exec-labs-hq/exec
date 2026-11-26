//! Completion-hint handling and bounded, free curation scheduling.

use std::sync::Arc;

use chrono::Utc;
use exec_memory_protocol::errors::MemoryProtocolError;
use rusqlite::{params, Connection};
use tokio::time::{sleep, Duration};

use crate::curation::chat_fingerprint::chat_fingerprint;
use crate::curation::filter::{evaluate, FilterEvent, FilterResult};
use crate::db::DbHandle;
use crate::queue::job::enqueue_curation;
use crate::shutdown::ShutdownSignal;

const SWEEP_EVERY: Duration = Duration::from_secs(60);
const QUIET_AFTER_SIGNAL: i64 = 120;
const IDLE_AFTER: i64 = 900;
const REPROCESS_GAP: i64 = 3600;
const MIN_NEW_EVENTS: i64 = 6;
const ACTIVE_CAP: usize = 50;
const LOOKAHEAD: usize = 200;

#[derive(Debug)]
struct SweepTrajectory {
    id: String,
    event_count: i64,
    judged_fingerprint: Option<String>,
}

pub async fn run_sweeper(db: Arc<DbHandle>, mut shutdown: ShutdownSignal) {
    loop {
        if db
            .with_write(|conn| sweep_once(conn, Utc::now().timestamp()))
            .await
            .is_err()
        {
            tracing::warn!(target: "exec-memoryd", "curation sweep failed");
        }
        tokio::select! {
            _ = shutdown.recv() => break,
            _ = sleep(SWEEP_EVERY) => {}
        }
    }
}

/// Evaluates at most `LOOKAHEAD` quiet trajectories and fills only the available queue room.
/// The window holds only chats that could be queued, so chats already judged and unchanged
/// never push older unprocessed chats out of it.
pub fn sweep_once(conn: &mut Connection, now: i64) -> Result<usize, MemoryProtocolError> {
    let active: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM sync_queue WHERE work_kind = 'curate_trajectory'
             AND status IN ('queued', 'leased', 'running', 'blocked')",
            [],
            |row| row.get(0),
        )
        .map_err(internal)?;
    let room = ACTIVE_CAP.saturating_sub(active.max(0) as usize);
    if room == 0 {
        return Ok(0);
    }

    let trajectories = select_candidates(conn, now)?;
    let mut scored = Vec::new();
    for trajectory in trajectories {
        let (fingerprint, events) = trajectory_events(conn, &trajectory.id)?;
        if trajectory.judged_fingerprint.as_deref() == Some(&fingerprint) {
            continue;
        }
        match evaluate(&events) {
            FilterResult::Skip(reason) => {
                mark_skipped(conn, &trajectory, &fingerprint, reason, now)?
            }
            FilterResult::Points(points) => scored.push((points, trajectory.id)),
        }
    }

    scored.sort_by(|left, right| right.0.cmp(&left.0).then_with(|| left.1.cmp(&right.1)));
    for (points, trajectory_id) in scored.iter().take(room) {
        enqueue_curation(conn, trajectory_id, *points)?;
        conn.execute(
            "UPDATE trajectories SET scan_points = ?1 WHERE id = ?2",
            params![points, trajectory_id],
        )
        .map_err(internal)?;
    }
    Ok(scored.len().min(room))
}

/// Records a session completion hint. It only accelerates a trajectory that was active recently.
pub fn mark_completed(
    conn: &mut Connection,
    harness_id: &str,
    native_session_id: Option<&str>,
    project_id: Option<&str>,
    at_ms: i64,
) -> Result<usize, MemoryProtocolError> {
    let at = normalize_seconds(at_ms);
    let lower_bound = at - 5 * 60;
    let session_id = native_session_id.filter(|value| !value.is_empty());
    let project_id = project_id.filter(|value| !value.is_empty());
    let changed = match (session_id, project_id) {
        (Some(session_id), Some(project_id)) => conn
            .execute(
                "UPDATE trajectories SET completed_hint_at = ?1
             WHERE harness_id = ?2 AND native_session_id = ?3
               AND project_id = ?4 AND last_event_at BETWEEN ?5 AND ?1",
                params![at, harness_id, session_id, project_id, lower_bound],
            )
            .map_err(internal)?,
        (None, Some(project_id)) => {
            mark_unique_project_trajectory(conn, harness_id, project_id, lower_bound, at)?
        }
        _ => 0,
    };
    Ok(changed)
}

fn mark_unique_project_trajectory(
    conn: &Connection,
    harness_id: &str,
    project_id: &str,
    lower_bound: i64,
    at: i64,
) -> Result<usize, MemoryProtocolError> {
    let ids = {
        let mut statement = conn
            .prepare(
                "SELECT id FROM trajectories
                 WHERE harness_id = ?1 AND project_id = ?2
                   AND last_event_at BETWEEN ?3 AND ?4
                 ORDER BY last_event_at DESC, id ASC LIMIT 2",
            )
            .map_err(internal)?;
        let ids = statement
            .query_map(params![harness_id, project_id, lower_bound, at], |row| {
                row.get(0)
            })
            .map_err(internal)?
            .collect::<Result<Vec<String>, _>>()
            .map_err(internal)?;
        ids
    };
    let [trajectory_id] = ids.as_slice() else {
        return Ok(0);
    };
    conn.execute(
        "UPDATE trajectories SET completed_hint_at = ?1 WHERE id = ?2",
        params![at, trajectory_id],
    )
    .map_err(internal)
}

fn select_candidates(
    conn: &Connection,
    now: i64,
) -> Result<Vec<SweepTrajectory>, MemoryProtocolError> {
    let mut statement = conn
        .prepare(
            "SELECT id,
                    (SELECT COUNT(*) FROM trajectory_events e WHERE e.trajectory_id = t.id AND e.is_active = 1),
                    judged_fingerprint
             FROM trajectories t
             WHERE last_event_at IS NOT NULL
               AND processing_hold IS NULL
               AND ((completed_hint_at IS NOT NULL AND last_event_at <= ?1 - ?2)
                    OR last_event_at <= ?1 - ?3)
               AND (judged_at IS NULL OR (
                    last_event_at > judged_at
                    -- The throttle protects paid classifier calls. A chat the free filter
                    -- turned away (scan_points = 0) never reached one, so new messages
                    -- earn it another free look straight away.
                    AND (scan_points = 0 OR (
                        judged_at <= ?1 - ?5
                        AND (SELECT COUNT(*) FROM trajectory_events e
                             WHERE e.trajectory_id = t.id AND e.is_active = 1)
                            - COALESCE(judged_event_count, 0) >= ?6))))
               AND NOT EXISTS (
                    SELECT 1 FROM sync_queue q WHERE q.subject_id = t.id
                      AND q.work_kind = 'curate_trajectory'
                      AND q.status IN ('queued', 'leased', 'running', 'blocked')
               )
             ORDER BY (completed_hint_at IS NOT NULL) DESC, last_event_at DESC
             LIMIT ?4",
        )
        .map_err(internal)?;
    let trajectories = statement
        .query_map(
            params![
                now,
                QUIET_AFTER_SIGNAL,
                IDLE_AFTER,
                LOOKAHEAD as i64,
                REPROCESS_GAP,
                MIN_NEW_EVENTS
            ],
            |row| {
                Ok(SweepTrajectory {
                    id: row.get(0)?,
                    event_count: row.get(1)?,
                    judged_fingerprint: row.get(2)?,
                })
            },
        )
        .map_err(internal)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(internal)?;
    Ok(trajectories)
}

fn trajectory_events(
    conn: &Connection,
    trajectory_id: &str,
) -> Result<(String, Vec<FilterEvent>), MemoryProtocolError> {
    let mut statement = conn
        .prepare(
            "SELECT id, logical_key, revision_hash, role, tool_name, content_redacted
             FROM trajectory_events WHERE trajectory_id = ?1 AND is_active = 1 ORDER BY sequence ASC",
        )
        .map_err(internal)?;
    let rows = statement
        .query_map([trajectory_id], |row| {
            Ok((
                FilterEvent {
                    id: row.get(0)?,
                    role: row.get(3)?,
                    tool_name: row.get(4)?,
                    content: row.get(5)?,
                },
                (row.get::<_, String>(1)?, row.get::<_, String>(2)?),
            ))
        })
        .map_err(internal)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(internal)?;
    let fingerprint =
        chat_fingerprint(&rows.iter().map(|(_, key)| key.clone()).collect::<Vec<_>>());
    Ok((
        fingerprint,
        rows.into_iter().map(|(event, _)| event).collect(),
    ))
}

fn mark_skipped(
    conn: &mut Connection,
    trajectory: &SweepTrajectory,
    fingerprint: &str,
    reason: &str,
    now: i64,
) -> Result<(), MemoryProtocolError> {
    let result_json = serde_json::json!({ "gate_reason": reason }).to_string();
    conn.execute(
        "UPDATE trajectories SET judged_fingerprint = ?1, judged_event_count = ?2,
                judged_at = ?3, judgement_json = ?4, scan_points = 0,
                processing_hold = NULL, processing_hold_code = NULL, processing_hold_at = NULL
          WHERE id = ?5",
        params![
            fingerprint,
            trajectory.event_count,
            now,
            result_json,
            trajectory.id
        ],
    )
    .map_err(internal)?;
    Ok(())
}

fn normalize_seconds(value: i64) -> i64 {
    if value > 100_000_000_000 {
        value / 1000
    } else {
        value
    }
}

fn internal(error: impl ToString) -> MemoryProtocolError {
    MemoryProtocolError::Internal(error.to_string())
}
