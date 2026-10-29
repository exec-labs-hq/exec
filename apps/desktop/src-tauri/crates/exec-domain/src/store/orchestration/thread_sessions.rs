//! The honest session summary the sidebar shows for one workspace.
//!
//! Every plain chat, delegated worker, and queued request of a workspace is one
//! session row with one status. The icon and the popover read the same rows, so
//! neither can claim what the other cannot show. Counts are taken over all rows;
//! the sidebar asks for the eight most pressing, and the full list asks for more.

use rusqlite::{params, Connection};
use serde::Serialize;

use crate::store::{db_error, Store};

/// What the sidebar popover shows.
pub const SESSION_ROWS_MAX: i64 = 8;
/// The most rows any caller may ask for, so the full list stays bounded.
pub const SESSION_ROWS_ALL_MAX: i64 = 500;

/// A requested row limit, kept between one row and the cap.
pub fn clamp_rows(requested: i64) -> i64 {
    requested.clamp(1, SESSION_ROWS_ALL_MAX)
}

/// One session per row: a chat in the workspace that no worker owns.
const CHATS: &str = "
  SELECT c.id AS id, c.thread_id AS thread_id, c.id AS conversation_id, NULL AS terminal_slot_id,
         c.harness_id AS harness_id, c.title AS title, NULL AS task,
         CASE WHEN EXISTS(SELECT 1 FROM runs r WHERE r.parent_conversation_id = c.id AND r.phase <> 'settled')
              THEN 'Orchestrator' ELSE 'Chat' END AS role_label, 'shared' AS isolation,
         CASE WHEN c.state = 'failed' THEN 'failed' WHEN c.state = 'creating' THEN 'starting'
              WHEN c.state = 'waiting' AND open_turn.found THEN 'needs_you'
              WHEN c.state = 'working' AND open_turn.found THEN 'working' ELSE 'idle' END AS status,
         c.state = 'failed' AND c.failed_at_ms IS NOT NULL
           AND (c.failure_seen_at_ms IS NULL OR c.failure_seen_at_ms < c.failed_at_ms) AS failed_unseen,
         CASE WHEN c.updated_at >= 100000000000 THEN c.updated_at ELSE c.updated_at * 1000 END AS updated_at_ms
  FROM conversations AS c JOIN threads AS t ON t.id = c.thread_id
  LEFT JOIN (SELECT conversation_id, 1 AS found FROM conversation_turns
             WHERE terminal_state IS NULL GROUP BY conversation_id) AS open_turn ON open_turn.conversation_id = c.id
  WHERE c.user_id = ?2 AND c.deleted_at IS NULL AND c.archived_at IS NULL
    AND t.user_id = ?2 AND t.deleted_at IS NULL AND t.state = 'active'
    AND (open_turn.found IS NOT NULL
         OR EXISTS(SELECT 1 FROM conversation_items ci WHERE ci.conversation_id = c.id AND ci.deleted_at IS NULL
                     AND ci.kind IN ('assistant_message', 'activity', 'command', 'question', 'approval_request', 'summary'))
         OR EXISTS(SELECT 1 FROM runs r JOIN orchestration_workers w ON w.run_id = r.id
                   WHERE r.parent_conversation_id = c.id AND w.parent_worker_id IS NOT NULL))
    AND NOT EXISTS(SELECT 1 FROM orchestration_worker_attempts a JOIN orchestration_workers aw ON aw.id = a.worker_id
                   WHERE a.child_conversation_id = c.id AND aw.parent_worker_id IS NOT NULL)";

/// A worker below the Run's control root. It needs the person when one of its
/// questions waits where only a person can answer: with an idle root, or at a
/// terminal permission prompt. A question to a parent that is working is the
/// parent's to handle.
const WORKERS: &str = "
  SELECT w.id, r.thread_id, a.child_conversation_id, a.terminal_slot_id, COALESCE(a.harness_id, ''),
         w.title, w.task, CASE WHEN w.role_source = 'adhoc' THEN 'on the fly' ELSE w.role_name END, w.isolation,
         CASE WHEN w.state = 'failed' THEN 'failed' WHEN w.state = 'stopped' THEN 'stopped'
              WHEN w.state = 'completed' THEN 'done'
              WHEN EXISTS(
                SELECT 1 FROM orchestration_messages q JOIN orchestration_workers rcpt ON rcpt.id = q.to_worker_id
                WHERE q.run_id = w.run_id AND q.from_worker_id = w.id AND q.kind = 'question' AND q.resolved_at_ms IS NULL
                  AND ((rcpt.parent_worker_id IS NULL AND rcpt.turn_phase = 'idle')
                       OR (q.from_kind = 'system' AND (
                             SELECT o.reason_code FROM orchestration_worker_observations o
                             WHERE o.worker_id = w.id ORDER BY o.generation DESC, o.sequence DESC LIMIT 1) = 'permission')))
                THEN 'needs_you'
              WHEN w.state = 'starting' THEN 'starting' WHEN w.turn_phase = 'waiting' THEN 'waiting'
              WHEN w.turn_phase = 'idle' THEN 'idle' ELSE 'working' END,
         w.state = 'failed' AND (w.failure_seen_at_ms IS NULL OR w.failure_seen_at_ms < w.updated_at_ms),
         w.updated_at_ms
  FROM orchestration_workers AS w JOIN runs AS r ON r.id = w.run_id JOIN threads AS t ON t.id = r.thread_id
  LEFT JOIN orchestration_worker_attempts AS a ON a.worker_id = w.id AND a.generation = w.current_generation
  WHERE r.user_id = ?2 AND t.deleted_at IS NULL AND t.state = 'active' AND w.parent_worker_id IS NOT NULL";

/// A request still waiting for room to start.
const QUEUED: &str = "
  SELECT q.queue_id, q.thread_id, NULL, NULL, COALESCE(q.requested_agent_id, ''), q.title, q.task,
         'Queued', 'shared', 'queued', 0, q.created_at_ms
  FROM orchestration_queued_requests AS q
  JOIN threads AS t ON t.id = q.thread_id
  WHERE q.user_id = ?2 AND t.deleted_at IS NULL AND t.state = 'active'";

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionCounts {
    pub needs_you: i64,
    pub working: i64,
    pub waiting: i64,
    pub failed_unseen: i64,
    pub paused: i64,
    pub idle: i64,
    pub total: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionRow {
    pub id: String,
    pub conversation_id: Option<String>,
    pub terminal_slot_id: Option<String>,
    pub harness_id: String,
    pub title: String,
    pub role_label: String,
    pub isolation: String,
    pub status_state: String,
    pub status_label: &'static str,
    pub updated_at_ms: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ThreadSessions {
    pub counts: SessionCounts,
    pub sessions: Vec<SessionRow>,
    /// Agents working right now across every active workspace of the person.
    pub active_parallel_count: i64,
}

fn label(state: &str) -> &'static str {
    match state {
        "needs_you" => "Needs you",
        "failed" => "Failed",
        "working" => "Working",
        "waiting" => "Waiting",
        "starting" => "Starting",
        "queued" => "Queued",
        "done" => "Done",
        "stopped" => "Stopped",
        _ => "Idle",
    }
}

/// Most pressing first.
const RANK: &str = "CASE status WHEN 'needs_you' THEN 0 WHEN 'failed' THEN 1 WHEN 'working' THEN 2
  WHEN 'waiting' THEN 2 WHEN 'starting' THEN 3 WHEN 'queued' THEN 4 WHEN 'idle' THEN 5
  WHEN 'done' THEN 6 ELSE 7 END";

fn sessions_cte() -> String {
    format!(
        "WITH s(id, thread_id, conversation_id, terminal_slot_id, harness_id, title, task, role_label,
                isolation, status, failed_unseen, updated_at_ms) AS ({CHATS} UNION ALL {WORKERS} UNION ALL {QUEUED})"
    )
}

const GENERIC_TITLES: &[&str] = &[
    "worker",
    "orchestrator",
    "investigator",
    "implementer",
    "planner",
    "reviewer",
    "queued",
    "on the fly",
    "adhoc",
];

fn resolve_session_title(raw_title: &str, task: Option<&str>, role_label: &str) -> String {
    let t = raw_title.trim();
    let generic = t.is_empty()
        || t.eq_ignore_ascii_case(role_label.trim())
        || t.starts_with("Attached ")
        || GENERIC_TITLES.contains(&t.to_ascii_lowercase().as_str());
    if generic {
        if let Some(derived) = task.and_then(crate::store::conversations::derive_conversation_title)
        {
            return derived;
        }
    }
    crate::store::conversations::derive_conversation_title(t).unwrap_or_else(|| {
        if t.is_empty() || t.starts_with("Attached ") {
            "New chat".into()
        } else {
            t.to_owned()
        }
    })
}

fn read(
    connection: &Connection,
    user_id: &str,
    thread_id: &str,
    rows: i64,
) -> rusqlite::Result<ThreadSessions> {
    let _ = crate::store::conversations::heal_attached_placeholder_titles(connection);
    let cte = sessions_cte();
    let counts = connection.query_row(
        &format!(
            "{cte} SELECT
               COALESCE(SUM(status = 'needs_you'), 0), COALESCE(SUM(status = 'working'), 0),
               COALESCE(SUM(status IN ('waiting', 'queued')), 0), COALESCE(SUM(failed_unseen), 0),
               (SELECT COUNT(*) FROM runs r JOIN orchestration_parent_wakes pw ON pw.run_id = r.id
                WHERE r.thread_id = ?1 AND r.user_id = ?2 AND r.phase <> 'settled'
                  AND pw.paused_at_ms IS NOT NULL),
               COALESCE(SUM(status = 'idle'), 0), COUNT(*)
             FROM s WHERE thread_id = ?1"
        ),
        params![thread_id, user_id],
        |row| {
            Ok(SessionCounts {
                needs_you: row.get(0)?,
                working: row.get(1)?,
                waiting: row.get(2)?,
                failed_unseen: row.get(3)?,
                paused: row.get(4)?,
                idle: row.get(5)?,
                total: row.get(6)?,
            })
        },
    )?;
    let sessions = connection
        .prepare(&format!(
            "{cte} SELECT id, conversation_id, terminal_slot_id, harness_id, title, task, role_label,
                           isolation, status, updated_at_ms
             FROM s WHERE thread_id = ?1 ORDER BY {RANK}, updated_at_ms DESC, title, id LIMIT {rows}"
        ))?
        .query_map(params![thread_id, user_id], |row| {
            let raw_title: String = row.get(4)?;
            let task: Option<String> = row.get(5)?;
            let role_label: String = row.get(6)?;
            let status: String = row.get(8)?;
            Ok(SessionRow {
                id: row.get(0)?,
                conversation_id: row.get(1)?,
                terminal_slot_id: row.get(2)?,
                harness_id: row.get(3)?,
                title: resolve_session_title(&raw_title, task.as_deref(), &role_label),
                role_label,
                isolation: row.get(7)?,
                status_label: label(&status),
                status_state: status,
                updated_at_ms: row.get(9)?,
            })
        })?
        .collect::<Result<_, _>>()?;
    let active_parallel_count = connection.query_row(
        &format!("{cte} SELECT COUNT(*) FROM s WHERE status = 'working'"),
        params![thread_id, user_id],
        |row| row.get(0),
    )?;
    Ok(ThreadSessions {
        counts,
        sessions,
        active_parallel_count,
    })
}

impl Store {
    /// The session summary of one workspace the person owns.
    pub fn orchestration_thread_sessions(
        &self,
        user_id: &str,
        thread_id: &str,
    ) -> Result<ThreadSessions, String> {
        self.orchestration_thread_sessions_limited(user_id, thread_id, SESSION_ROWS_MAX)
    }

    /// The same summary with up to `rows` sessions, never more than [`SESSION_ROWS_ALL_MAX`].
    pub fn orchestration_thread_sessions_limited(
        &self,
        user_id: &str,
        thread_id: &str,
        rows: i64,
    ) -> Result<ThreadSessions, String> {
        let connection = self.lock_connection()?;
        read(&connection, user_id, thread_id, clamp_rows(rows)).map_err(db_error)
    }

    /// The person opened this failed session: its red icon clears. Opening the
    /// workspace never does, and a session that runs again is no longer failed.
    pub fn orchestration_thread_session_seen(
        &self,
        user_id: &str,
        thread_id: &str,
        session_id: &str,
        now_ms: i64,
    ) -> Result<(), String> {
        let connection = self.lock_connection()?;
        connection
            .execute(
                "UPDATE conversations SET failure_seen_at_ms = ?1
                 WHERE id = ?2 AND thread_id = ?3 AND user_id = ?4 AND failed_at_ms IS NOT NULL",
                params![now_ms, session_id, thread_id, user_id],
            )
            .map_err(db_error)?;
        connection
            .execute(
                "UPDATE orchestration_workers SET failure_seen_at_ms = ?1
                 WHERE id = ?2 AND state = 'failed'
                   AND run_id IN (SELECT id FROM runs WHERE thread_id = ?3 AND user_id = ?4)",
                params![now_ms, session_id, thread_id, user_id],
            )
            .map_err(db_error)?;
        Ok(())
    }
}
