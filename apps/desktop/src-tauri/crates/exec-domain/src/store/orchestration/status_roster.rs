//! The rows of a roster: one agent each, with the state an agent sees and the
//! facts behind it.
//!
//! The visible state is derived, never stored, and is derived in SQL in one
//! place so that a roster row, a state filter, and a digest count cannot
//! disagree about what "waiting" means.

use rusqlite::{params, Connection, Row};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::orchestration::delegation_policy::QUEUE_DEADLINE_MS;
use crate::store::db_error;
use crate::store::orchestration::types::QUIET_AFTER_MS;

/// One agent as the roster shows it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RosterRow {
    pub worker_id: String,
    pub path: String,
    pub role: String,
    pub role_source: String,
    pub saved_role_id: Option<String>,
    pub title: String,
    pub mode: Option<String>,
    pub state: String,
    pub depth: i64,
    pub isolation: String,
    pub worktree_id: Option<String>,
    pub port_offset: Option<i64>,
    pub base_commit_sha: Option<String>,
    pub result_commit_sha: Option<String>,
    pub metrics: Option<Value>,
    pub promoted: bool,
    pub activity: Option<String>,
    pub idle_ms: Option<i64>,
    /// The agent's own latest status line and when it wrote it.
    pub declared: Option<(String, i64)>,
    pub holds_write_lease: bool,
    /// How long a queued item has waited.
    pub queued_for_ms: Option<i64>,
    pub open_questions: i64,
    pub unread: i64,
    /// When it was made: the first half of its place in a page.
    pub created_ms: i64,
    /// `tools` when the agent holds an Exec tool capability, otherwise `observed`.
    pub tier: Option<String>,
}

/// How many agents are in one state, with a few of their paths.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DigestRow {
    pub state: String,
    pub count: i64,
    pub sample: Vec<String>,
}

/// The state an agent sees for a worker. Binds `?1` as the current time.
/// `worker` is the worker alias, `attempt` its current attempt, `chat` its conversation.
fn worker_state(worker: &str, attempt: &str, chat: &str) -> String {
    format!(
        "CASE
           WHEN {worker}.state IN ('starting','active') AND {worker}.turn_phase = 'settling' THEN 'finishing'
           WHEN {worker}.state = 'starting' THEN 'starting'
           WHEN {worker}.state = 'active' AND EXISTS (
                SELECT 1 FROM orchestration_messages AS ask WHERE ask.from_worker_id = {worker}.id
                  AND ask.kind = 'question' AND ask.resolved_at_ms IS NULL) THEN 'asking'
           WHEN {worker}.state = 'active' AND {worker}.turn_phase = 'waiting' THEN 'waiting'
           WHEN {worker}.state = 'active' AND {worker}.turn_phase = 'idle' THEN 'idle'
           WHEN {worker}.state = 'active' AND ?1 - MAX(COALESCE({attempt}.activity_at_ms, 0),
                COALESCE({chat}.updated_at * 1000, 0), {worker}.updated_at_ms) > {QUIET_AFTER_MS} THEN 'quiet'
           WHEN {worker}.state = 'active' THEN 'running'
           WHEN {worker}.state = 'completed' THEN 'done'
           WHEN {worker}.state = 'failed' AND {attempt}.failure_code = 'expired' THEN 'expired'
           WHEN {worker}.state = 'failed' THEN 'failed'
           ELSE 'stopped'
         END"
    )
}

/// The state of a queued item. Binds `?1` as the current time.
fn queued_state(queued: &str) -> String {
    format!(
        "CASE
           WHEN {queued}.created_at_ms + {QUEUE_DEADLINE_MS} <= ?1 THEN 'expired'
           WHEN EXISTS (SELECT 1 FROM json_each({queued}.depends_on_json) AS dependency
                        WHERE NOT EXISTS (SELECT 1 FROM orchestration_workers AS sibling
                                          WHERE sibling.parent_worker_id = {queued}.parent_worker_id
                                            AND sibling.name = dependency.value
                                            AND sibling.state = 'completed')) THEN 'blocked'
           ELSE 'queued'
         END"
    )
}

/// The columns [`read_row`] reads for a started worker. `?1` is now.
fn worker_select() -> String {
    let state = worker_state("w", "a", "c");
    format!(
        "SELECT w.id AS row_id, w.path, w.role_name, w.role_source, w.saved_role_id, w.title, a.interface_mode,
                {state} AS visible_state, w.isolation, w.child_worktree_id, w.port_offset, w.base_commit_sha,
                w.result_commit_sha, w.promoted_at_ms IS NOT NULL, a.activity_state,
                CASE WHEN a.activity_at_ms IS NULL THEN NULL ELSE ?1 - a.activity_at_ms END,
                EXISTS (SELECT 1 FROM worktree_write_leases AS l WHERE l.holder_worker_id = w.id),
                (SELECT COUNT(*) FROM orchestration_messages AS q WHERE q.from_worker_id = w.id
                   AND q.kind = 'question' AND q.resolved_at_ms IS NULL),
                (SELECT COUNT(*) FROM orchestration_messages AS m WHERE m.to_worker_id = w.id
                   AND m.run_seq > COALESCE((SELECT acked_through FROM orchestration_inboxes WHERE worker_id = w.id), 0)),
                (SELECT r.metrics_json FROM orchestration_messages AS r WHERE r.from_worker_id = w.id
                   AND r.kind = 'result' ORDER BY r.run_seq DESC LIMIT 1),
                (SELECT s.text || char(31) || s.created_at_ms FROM orchestration_messages AS s
                 WHERE s.from_worker_id = w.id AND s.kind = 'status' AND s.from_kind = 'agent'
                 ORDER BY s.run_seq DESC LIMIT 1),
                NULL, w.created_at_ms AS created_ms,
                CASE WHEN EXISTS (SELECT 1 FROM mcp_conversation_capabilities AS cap
                                  WHERE cap.conversation_id = a.child_conversation_id
                                    AND cap.orchestration <> 'none') THEN 'tools' ELSE 'observed' END
         FROM orchestration_workers AS w
         LEFT JOIN orchestration_worker_attempts AS a
           ON a.worker_id = w.id AND a.generation = w.current_generation
         LEFT JOIN conversations AS c ON c.id = a.child_conversation_id"
    )
}

/// The columns [`read_row`] reads for a queued item. `?1` is now.
fn queued_select() -> String {
    let state = queued_state("q");
    format!(
        "SELECT q.queue_id AS row_id, parent.path || '/' || COALESCE(q.name, q.queue_id),
                json_extract(q.role_snapshot_json, '$.name'), q.role_source, NULL, q.title,
                json_extract(q.role_snapshot_json, '$.candidates[0].mode'),
                {state} AS visible_state, q.isolation, NULL, NULL, q.base_commit_sha, NULL, 0, NULL, NULL, 0,
                0, 0, NULL, NULL, ?1 - q.created_at_ms, q.created_at_ms AS created_ms, NULL
         FROM orchestration_queued_requests AS q
         JOIN orchestration_workers AS parent ON parent.id = q.parent_worker_id"
    )
}

fn read_row(row: &Row<'_>) -> rusqlite::Result<RosterRow> {
    let path: String = row.get(1)?;
    let declared: Option<String> = row.get(20)?;
    Ok(RosterRow {
        worker_id: row.get(0)?,
        depth: path.matches('/').count() as i64 - 1,
        path,
        role: row.get::<_, Option<String>>(2)?.unwrap_or_default(),
        role_source: row.get(3)?,
        saved_role_id: row.get(4)?,
        title: row.get(5)?,
        mode: row.get(6)?,
        state: row.get(7)?,
        isolation: row.get(8)?,
        worktree_id: row.get(9)?,
        port_offset: row.get(10)?,
        base_commit_sha: row.get(11)?,
        result_commit_sha: row.get(12)?,
        promoted: row.get(13)?,
        activity: row.get(14)?,
        idle_ms: row.get(15)?,
        holds_write_lease: row.get(16)?,
        open_questions: row.get(17)?,
        unread: row.get(18)?,
        metrics: row
            .get::<_, Option<String>>(19)?
            .and_then(|text| serde_json::from_str(&text).ok()),
        declared: declared.and_then(|text| {
            let (words, at) = text.split_once('\u{1f}')?;
            Some((words.to_string(), at.parse().ok()?))
        }),
        queued_for_ms: row.get(21)?,
        created_ms: row.get(22)?,
        tier: row.get(23)?,
    })
}

/// Which table a state lives in: waiting items are queue rows and the rest are workers.
fn is_queue_state(state: &str) -> bool {
    matches!(state, "queued" | "blocked")
}

/// The agent with this id, started or queued, as a roster row.
pub(super) fn row_of(
    connection: &Connection,
    worker_id: &str,
    now_ms: i64,
) -> Result<Option<RosterRow>, String> {
    let sql = format!("{} WHERE w.id = ?2", worker_select());
    match connection.query_row(&sql, params![now_ms, worker_id], read_row) {
        Ok(row) => Ok(Some(row)),
        Err(rusqlite::Error::QueryReturnedNoRows) => Ok(None),
        Err(other) => Err(db_error(other)),
    }
}

/// Where a page of rows starts: after the row created at `created_at_ms` with `id`.
pub type PageCursor = (i64, String);

/// Up to `limit` children of `parent_id` in `state` (any state when `None`), oldest first,
/// after `after`. Started workers and queued items are both children.
pub(super) fn children(
    connection: &Connection,
    parent_id: &str,
    state: Option<&str>,
    after: Option<&PageCursor>,
    limit: i64,
    now_ms: i64,
) -> Result<Vec<RosterRow>, String> {
    let (after_ms, after_id) = after.map_or((-1, ""), |(ms, id)| (*ms, id.as_str()));
    let mut rows = Vec::new();
    for (select, wanted) in [(worker_select(), false), (queued_select(), true)] {
        if state.is_some_and(|s| is_queue_state(s) != wanted) {
            continue;
        }
        let parent = if wanted {
            "q.parent_worker_id"
        } else {
            "w.parent_worker_id"
        };
        let sql = format!(
            "SELECT * FROM ({select} WHERE {parent} = ?2) WHERE (created_ms, row_id) > (?3, ?4)
               AND (?5 IS NULL OR visible_state = ?5) ORDER BY created_ms, row_id LIMIT ?6"
        );
        let found = connection
            .prepare(&sql)
            .map_err(db_error)?
            .query_map(
                params![now_ms, parent_id, after_ms, after_id, state, limit],
                read_row,
            )
            .map_err(db_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_error)?;
        rows.extend(found);
    }
    rows.sort_by(|a, b| creation_key(a).cmp(&creation_key(b)));
    rows.truncate(limit as usize);
    Ok(rows)
}

/// What orders a page: when the child was made, then its id.
pub fn creation_key(row: &RosterRow) -> (i64, &str) {
    (row.created_ms, &row.worker_id)
}

/// How many children of `parent_id` are in each state, with up to three paths of each.
pub(super) fn digest(
    connection: &Connection,
    parent_id: &str,
    now_ms: i64,
) -> Result<Vec<DigestRow>, String> {
    let mut counts: std::collections::BTreeMap<String, i64> = std::collections::BTreeMap::new();
    for (select, parent) in [
        (worker_select(), "w.parent_worker_id"),
        (queued_select(), "q.parent_worker_id"),
    ] {
        let sql = format!(
            "SELECT visible_state, COUNT(*) FROM ({select} WHERE {parent} = ?2) GROUP BY visible_state"
        );
        let found: Vec<(String, i64)> = connection
            .prepare(&sql)
            .map_err(db_error)?
            .query_map(params![now_ms, parent_id], |r| Ok((r.get(0)?, r.get(1)?)))
            .map_err(db_error)?
            .collect::<Result<_, _>>()
            .map_err(db_error)?;
        for (state, count) in found {
            *counts.entry(state).or_default() += count;
        }
    }
    counts
        .into_iter()
        .map(|(state, count)| {
            let sample = children(
                connection,
                parent_id,
                Some(&state),
                None,
                DIGEST_SAMPLE,
                now_ms,
            )?
            .into_iter()
            .map(|row| row.path)
            .collect();
            Ok(DigestRow {
                state,
                count,
                sample,
            })
        })
        .collect()
}

/// Paths a digest row shows as examples.
const DIGEST_SAMPLE: i64 = 3;
