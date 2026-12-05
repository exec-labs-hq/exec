//! Verify a persisted external grant without allocating an MCP session.

use super::{registrations, McpClient, OpenExternalSession};
use crate::store::{db_error, Store};
use rusqlite::{params, Connection, OpenFlags};
use std::path::Path;

pub(super) fn verify(
    db: &Connection,
    request: &OpenExternalSession,
    path: &str,
) -> Result<McpClient, String> {
    let client = registrations::client(db, &request.connection_id)?
        .ok_or("Approve this connection in Exec Settings.")?;
    let hash: String = db
        .query_row(
            "SELECT credential_hash FROM mcp_clients WHERE connection_id=?1",
            [&request.connection_id],
            |r| r.get(0),
        )
        .map_err(db_error)?;
    // The proof is fixed-length. Aggregate all byte differences before deciding.
    let proof_valid = hash.len() == request.credential_hash.len()
        && hash
            .bytes()
            .zip(request.credential_hash.bytes())
            .fold(0u8, |a, (x, y)| a | (x ^ y))
            == 0;
    if !proof_valid
        || client.user_id != request.user_id
        || client.account_epoch != request.account_epoch
        || client.revoked_at_ms.is_some()
        || client.expires_at_ms <= request.now_ms
        || client.workspace_path != path
    {
        return Err("Approve this connection again in Exec Settings.".into());
    }
    let owned:bool=db.query_row("SELECT EXISTS(SELECT 1 FROM threads AS t JOIN repositories AS r ON r.id=t.repository_id
            WHERE t.id=?1 AND r.id=?2 AND t.user_id=?3 AND r.user_id=?3 AND t.deleted_at IS NULL
            AND r.deleted_at IS NULL AND t.state='active')",params![client.thread_id,client.project_id,client.user_id],|r|r.get(0)).map_err(db_error)?;
    if !owned {
        return Err("That checkout is unavailable.".into());
    }
    let requested = &request.requested_policy;
    if requested.toolsets.is_empty()
        || requested
            .toolsets
            .iter()
            .any(|set| !client.policy.toolsets.contains(set))
    {
        return Err("This connection does not allow the requested tool groups.".into());
    }
    Ok(client)
}

impl Store {
    pub fn verify_external_grant(
        &self,
        request: &OpenExternalSession,
    ) -> Result<McpClient, String> {
        let path = registrations::canonical(&request.workspace_path)?;
        let connection = self.lock_connection()?;
        verify(&connection, request, &path)
    }

    /// Cold-start verification must not create, migrate or modify the database.
    pub fn verify_external_grant_on_disk(
        database: &Path,
        request: &OpenExternalSession,
    ) -> Result<McpClient, String> {
        let connection = Connection::open_with_flags(database, OpenFlags::SQLITE_OPEN_READ_ONLY)
            .map_err(db_error)?;
        let path = registrations::canonical(&request.workspace_path)?;
        verify(&connection, request, &path)
    }
}
