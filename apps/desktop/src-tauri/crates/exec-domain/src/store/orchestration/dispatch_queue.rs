//! Persistence of a queued item, separate from applying dispatcher decisions.
use crate::store::db_error;
use rusqlite::{params, Connection};

/// A queued item as stored.
pub(super) struct Queued {
    pub(super) queue_id: String,
    pub(super) parent_worker_id: String,
    pub(super) name: Option<String>,
    pub(super) title: String,
    pub(super) task: String,
    pub(super) base_commit_sha: Option<String>,
    pub(super) role_snapshot_json: String,
    pub(super) item_key: Option<String>,
    pub(super) request_sha256: Option<String>,
}

pub(super) fn read(connection: &Connection, queue_id: &str) -> Result<Queued, String> {
    connection
        .query_row(
            "SELECT queue_id, parent_worker_id, name, title, task, base_commit_sha,
                    role_snapshot_json, item_key, request_sha256
             FROM orchestration_queued_requests WHERE queue_id = ?1",
            params![queue_id],
            |r| {
                Ok(Queued {
                    queue_id: r.get(0)?,
                    parent_worker_id: r.get(1)?,
                    name: r.get(2)?,
                    title: r.get(3)?,
                    task: r.get(4)?,
                    base_commit_sha: r.get(5)?,
                    role_snapshot_json: r.get(6)?,
                    item_key: r.get(7)?,
                    request_sha256: r.get(8)?,
                })
            },
        )
        .map_err(db_error)
}

pub(super) fn delete(connection: &Connection, queue_id: &str) -> Result<(), String> {
    connection
        .execute(
            "DELETE FROM orchestration_queued_requests WHERE queue_id = ?1",
            params![queue_id],
        )
        .map_err(db_error)?;
    Ok(())
}
