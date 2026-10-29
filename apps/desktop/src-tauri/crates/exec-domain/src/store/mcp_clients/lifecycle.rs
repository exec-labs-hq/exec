use super::{sessions::session, ExternalSession};
use crate::store::{db_error, Store};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};

pub(in crate::store) fn end_session(
    connection: &Connection,
    id: &str,
    now_ms: i64,
) -> Result<(), String> {
    let root: Option<String> = connection
        .query_row(
            "SELECT root_worker_id FROM mcp_external_sessions WHERE session_id=?1",
            [id],
            |r| r.get(0),
        )
        .optional()
        .map_err(db_error)?
        .flatten();
    if let Some(root) = root {
        crate::store::orchestration::external_lifecycle::stop_external_root(
            connection, &root, now_ms,
        )?;
    }
    connection.execute("UPDATE mcp_external_sessions SET ended_at_ms=COALESCE(ended_at_ms,?2) WHERE session_id=?1",params![id,now_ms]).map_err(db_error)?;
    connection.execute("UPDATE mcp_conversation_capabilities SET revoked_at_ms=COALESCE(revoked_at_ms,?2) WHERE external_session_id=?1",params![id,now_ms]).map_err(db_error)?;
    Ok(())
}
pub(super) fn end_connection(
    connection: &Connection,
    id: &str,
    now_ms: i64,
) -> Result<Vec<ExternalSession>, String> {
    let ids:Vec<String>=connection.prepare("SELECT session_id FROM mcp_external_sessions WHERE connection_id=?1 AND ended_at_ms IS NULL").map_err(db_error)?
        .query_map([id],|r|r.get(0)).map_err(db_error)?.collect::<Result<_,_>>().map_err(db_error)?;
    let mut ended = Vec::new();
    for id in ids {
        if let Some(value) = session(connection, &id, now_ms)? {
            ended.push(value)
        }
        end_session(connection, &id, now_ms)?;
    }
    Ok(ended)
}
impl Store {
    pub fn close_external_session(&self, id: &str, now_ms: i64) -> Result<(), String> {
        let mut guard = self.lock_connection()?;
        let tx = guard
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        end_session(&tx, id, now_ms)?;
        tx.commit().map_err(db_error)
    }
    pub fn mcp_client_revoke(
        &self,
        user: &str,
        org: &str,
        id: &str,
        now_ms: i64,
    ) -> Result<Vec<ExternalSession>, String> {
        let mut guard = self.lock_connection()?;
        let tx = guard
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let client = super::registrations::client(&tx, id)?
            .filter(|c| c.user_id == user && c.organization_id == org)
            .ok_or("That connection is unavailable.")?;
        let ended = end_connection(&tx, &client.connection_id, now_ms)?;
        tx.execute("UPDATE mcp_clients SET revoked_at_ms=COALESCE(revoked_at_ms,?2),grant_revision=grant_revision+1 WHERE connection_id=?1",params![id,now_ms]).map_err(db_error)?;
        tx.commit().map_err(db_error)?;
        Ok(ended)
    }
    /// Called at startup and on account changes; no external process survives these fences.
    pub fn close_all_external_sessions(&self, now_ms: i64) -> Result<usize, String> {
        let mut guard = self.lock_connection()?;
        let tx = guard
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let ids: Vec<String> = tx
            .prepare("SELECT session_id FROM mcp_external_sessions WHERE ended_at_ms IS NULL")
            .map_err(db_error)?
            .query_map([], |r| r.get(0))
            .map_err(db_error)?
            .collect::<Result<_, _>>()
            .map_err(db_error)?;
        tx.execute("UPDATE mcp_external_work SET uncertain_at_ms=COALESCE(uncertain_at_ms,?1) WHERE finished_at_ms IS NULL",[now_ms]).map_err(db_error)?;
        tx.execute("UPDATE runs SET phase='needs_human',updated_at_ms=?1,version=version+1 WHERE phase<>'settled'
            AND id IN(SELECT run_id FROM mcp_external_work WHERE finished_at_ms IS NULL)",[now_ms]).map_err(db_error)?;
        for id in &ids {
            end_session(&tx, id, now_ms)?
        }
        tx.commit().map_err(db_error)?;
        Ok(ids.len())
    }
    /// Complete closed roots only after their durable child teardown has finished.
    pub fn settle_closed_external_runs(&self, now_ms: i64) -> Result<usize, String> {
        let mut guard = self.lock_connection()?;
        let tx = guard
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let expired:Vec<String>=tx.prepare("SELECT session_id FROM mcp_external_sessions AS s WHERE ended_at_ms IS NULL AND (
                expires_at_ms<=?1 OR EXISTS(SELECT 1 FROM runs AS r WHERE r.id=s.run_id AND (r.children_closed_at_ms IS NOT NULL OR r.phase='settled')))")
            .map_err(db_error)?.query_map([now_ms],|r|r.get(0)).map_err(db_error)?.collect::<Result<_,_>>().map_err(db_error)?;
        for id in expired {
            end_session(&tx, &id, now_ms)?
        }
        let settled=tx.execute("UPDATE runs SET phase='settled',outcome='stopped',ended_at_ms=?1,updated_at_ms=?1,version=version+1
            WHERE trigger='external_mcp' AND phase<>'settled' AND children_closed_at_ms IS NOT NULL
            AND NOT EXISTS(SELECT 1 FROM mcp_external_work AS work WHERE work.run_id=runs.id AND work.finished_at_ms IS NULL)
            AND NOT EXISTS(SELECT 1 FROM worktree_write_leases AS lease WHERE lease.run_id=runs.id)
            AND NOT EXISTS(SELECT 1 FROM orchestration_workers AS w JOIN orchestration_worker_attempts AS a ON a.worker_id=w.id
              WHERE w.run_id=runs.id AND a.state IN ('admitting','running'))
            AND NOT EXISTS(SELECT 1 FROM orchestration_queued_requests AS q WHERE q.parent_run_id=runs.id)", [now_ms]).map_err(db_error)?;
        tx.commit().map_err(db_error)?;
        Ok(settled)
    }
}

pub(in crate::store) fn fence_run(
    connection: &Connection,
    run_id: &str,
    now_ms: i64,
) -> Result<bool, String> {
    let id: Option<String> = connection
        .query_row(
            "SELECT session_id FROM mcp_external_sessions WHERE run_id=?1",
            [run_id],
            |r| r.get(0),
        )
        .optional()
        .map_err(db_error)?;
    if let Some(id) = id {
        if session(connection, &id, now_ms)?.is_none() {
            end_session(connection, &id, now_ms)?;
            return Ok(false);
        }
    }
    Ok(true)
}

impl Store {
    /// Stop a generation-fenced external root using its account-owned session.
    pub fn close_external_session_for_worker(
        &self,
        user_id: &str,
        worker_id: &str,
        generation: i64,
        now_ms: i64,
    ) -> Result<bool, String> {
        let mut guard = self.lock_connection()?;
        let tx = guard
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let id:Option<String>=tx.query_row("SELECT s.session_id FROM mcp_external_sessions AS s
            JOIN runs AS r ON r.id=s.run_id JOIN orchestration_workers AS w ON w.id=s.root_worker_id
            JOIN orchestration_worker_attempts AS a ON a.worker_id=w.id AND a.generation=w.current_generation
            WHERE r.user_id=?1 AND w.id=?2 AND w.current_generation=?3 AND a.interface_mode='external'
              AND w.parent_worker_id IS NULL AND w.role='orchestrator' AND w.run_id=r.id",
            params![user_id,worker_id,generation],|r|r.get(0)).optional().map_err(db_error)?;
        let Some(id) = id else { return Ok(false) };
        end_session(&tx, &id, now_ms)?;
        tx.commit().map_err(db_error)?;
        Ok(true)
    }
}
