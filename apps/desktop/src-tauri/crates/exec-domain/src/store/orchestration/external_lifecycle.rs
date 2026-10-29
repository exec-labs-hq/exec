//! External roots end by session lifetime. Child processes retain durable stop targets.
use crate::store::db_error;
use rusqlite::{params, Connection};

pub(in crate::store) fn stop_external_root(
    connection: &Connection,
    root: &str,
    now_ms: i64,
) -> Result<(), String> {
    let Some(agent) = super::identity::agent_by_id(connection, root)? else {
        return Ok(());
    };
    connection.execute("UPDATE orchestration_worker_attempts SET state='stopped',ended_at_ms=COALESCE(ended_at_ms,?2),failure_code='external_session_ended'
        WHERE worker_id=?1 AND interface_mode='external' AND state IN ('admitting','running')",params![root,now_ms]).map_err(db_error)?;
    connection
        .execute(
            "DELETE FROM worktree_write_leases WHERE holder_worker_id=?1 AND holder_generation=?2",
            params![root, agent.generation],
        )
        .map_err(db_error)?;
    super::stop_operations::stop_subtree(connection, &agent, now_ms)
        .map_err(|e| e.code.to_string())?;
    connection.execute("UPDATE orchestration_workers SET state='stopped',turn_phase='settling',children_closed_at_ms=COALESCE(children_closed_at_ms,?2),updated_at_ms=?2 WHERE id=?1",params![root,now_ms]).map_err(db_error)?;
    connection.execute("UPDATE runs SET children_closed_at_ms=COALESCE(children_closed_at_ms,?2),updated_at_ms=?2 WHERE id=?1",params![agent.run_id,now_ms]).map_err(db_error)?;
    Ok(())
}
