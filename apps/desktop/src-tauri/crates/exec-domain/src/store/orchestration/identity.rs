//! Who is calling, read from the ledger and never from an argument.
//!
//! A conversation is either the control root of a Run (`/root`) or the bound
//! conversation of a worker's attempt. Everything else about the caller, its
//! path, its worktree, whether it is still live, comes from the rows.

use rusqlite::{params, Connection, OptionalExtension, Row};

use crate::orchestration::address::AgentPath;
use crate::orchestration::types::SwarmIsolation;
use crate::store::db_error;

/// An agent as the ledger knows it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Agent {
    pub worker_id: String,
    pub generation: i64,
    pub run_id: String,
    pub path: AgentPath,
    pub role: String,
    pub isolation: SwarmIsolation,
    /// The worktree this agent writes in, which keys its write lease.
    pub worktree_key: String,
    pub parent_worker_id: Option<String>,
    /// Whether it can still act: a live worker whose current attempt is running.
    pub live: bool,
    /// A terminal agent, whose typed input is short.
    pub terminal: bool,
}

const SELECT: &str = "
  SELECT worker.id, worker.current_generation, worker.run_id, worker.path, worker.role,
         worker.isolation, worker.parent_worker_id,
         worker.state IN ('starting','active') AND worker.turn_phase <> 'settling' AND
           COALESCE((SELECT attempt.state IN ('admitting','running')
                     FROM orchestration_worker_attempts AS attempt
                     WHERE attempt.worker_id = worker.id
                       AND attempt.generation = worker.current_generation), 1),
         COALESCE((SELECT attempt.interface_mode = 'terminal'
                   FROM orchestration_worker_attempts AS attempt
                   WHERE attempt.worker_id = worker.id
                     AND attempt.generation = worker.current_generation), 0),
         COALESCE(worker.child_worktree_id,
           (SELECT ancestor.child_worktree_id FROM orchestration_workers AS ancestor
            WHERE ancestor.run_id = worker.run_id AND ancestor.isolation = 'worktree'
              AND substr(worker.path, 1, length(ancestor.path) + 1) = ancestor.path || '/'
            ORDER BY length(ancestor.path) DESC LIMIT 1),
           run.thread_id)
  FROM orchestration_workers AS worker
  JOIN runs AS run ON run.id = worker.run_id";

fn read_agent(row: &Row<'_>) -> rusqlite::Result<Agent> {
    let bad = |column: usize, what: &str| {
        rusqlite::Error::FromSqlConversionFailure(
            column,
            rusqlite::types::Type::Text,
            format!("unreadable {what}").into(),
        )
    };
    let path: String = row.get(3)?;
    let isolation: String = row.get(5)?;
    Ok(Agent {
        worker_id: row.get(0)?,
        generation: row.get(1)?,
        run_id: row.get(2)?,
        path: AgentPath::parse(&path).map_err(|_| bad(3, "agent path"))?,
        role: row.get(4)?,
        isolation: SwarmIsolation::parse(&isolation).ok_or_else(|| bad(5, "isolation"))?,
        parent_worker_id: row.get(6)?,
        live: row.get(7)?,
        terminal: row.get(8)?,
        worktree_key: row.get(9)?,
    })
}

/// The agent a conversation is: its Run's control root, or a worker it is bound to.
pub fn agent_for_conversation(
    connection: &Connection,
    conversation_id: &str,
) -> Result<Option<Agent>, String> {
    if let Some(session_id) = conversation_id.strip_prefix("external:") {
        let root: Option<String> = connection
            .query_row(
                "SELECT s.root_worker_id FROM mcp_external_sessions AS s JOIN mcp_clients AS c
             ON c.connection_id=s.connection_id JOIN runs AS r ON r.id=s.run_id
             WHERE s.session_id=?1 AND s.ended_at_ms IS NULL AND s.expires_at_ms>?2
               AND c.revoked_at_ms IS NULL AND c.expires_at_ms>?2
               AND s.grant_revision=c.grant_revision AND r.phase<>'settled'
               AND r.children_closed_at_ms IS NULL",
                params![session_id, chrono::Utc::now().timestamp_millis()],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_error)?
            .flatten();
        return root
            .map(|id| agent_by_id(connection, &id))
            .transpose()
            .map(Option::flatten);
    }
    let root = connection
        .query_row(
            &format!(
                "{SELECT} WHERE run.parent_conversation_id = ?1 AND run.phase <> 'settled'
                   AND worker.parent_worker_id IS NULL AND worker.role = 'orchestrator'"
            ),
            params![conversation_id],
            read_agent,
        )
        .optional()
        .map_err(db_error)?;
    if root.is_some() {
        return Ok(root);
    }
    connection
        .query_row(
            &format!(
                "{SELECT} WHERE worker.id = (
                   SELECT attempt.worker_id FROM orchestration_worker_attempts AS attempt
                   WHERE attempt.child_conversation_id = ?1
                   ORDER BY attempt.generation DESC LIMIT 1)"
            ),
            params![conversation_id],
            read_agent,
        )
        .optional()
        .map_err(db_error)
}

/// An agent by its worker id.
pub fn agent_by_id(connection: &Connection, worker_id: &str) -> Result<Option<Agent>, String> {
    connection
        .query_row(
            &format!("{SELECT} WHERE worker.id = ?1"),
            params![worker_id],
            read_agent,
        )
        .optional()
        .map_err(db_error)
}

/// An agent of `run_id` by its path.
pub fn agent_by_path(
    connection: &Connection,
    run_id: &str,
    path: &AgentPath,
) -> Result<Option<Agent>, String> {
    connection
        .query_row(
            &format!("{SELECT} WHERE worker.run_id = ?1 AND worker.path = ?2"),
            params![run_id, path.as_str()],
            read_agent,
        )
        .optional()
        .map_err(db_error)
}

/// The direct children of `parent`, oldest first, that can still act.
pub fn live_children(connection: &Connection, parent: &Agent) -> Result<Vec<Agent>, String> {
    let mut statement = connection
        .prepare(&format!(
            "{SELECT} WHERE worker.parent_worker_id = ?1 ORDER BY worker.created_at_ms, worker.id"
        ))
        .map_err(db_error)?;
    let children = statement
        .query_map(params![parent.worker_id], read_agent)
        .map_err(db_error)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(db_error)?;
    Ok(children.into_iter().filter(|child| child.live).collect())
}

/// The agent above `agent`, if it has one.
pub fn parent_of(connection: &Connection, agent: &Agent) -> Result<Option<Agent>, String> {
    match &agent.parent_worker_id {
        Some(parent) => agent_by_id(connection, parent),
        None => Ok(None),
    }
}
