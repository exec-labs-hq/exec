use super::{ExternalPolicy, McpClient, NewMcpClient};
use crate::store::{db_error, Store};
use rusqlite::{params, Connection, OptionalExtension, Row, TransactionBehavior};

pub(super) const COLUMNS: &str = "connection_id,user_id,organization_id,account_epoch,label,client_kind,project_id,thread_id,workspace_path,policy_json,grant_revision,expires_at_ms,revoked_at_ms,created_at_ms";
pub(super) fn read(row: &Row<'_>) -> rusqlite::Result<McpClient> {
    let policy: String = row.get(9)?;
    Ok(McpClient {
        connection_id: row.get(0)?,
        user_id: row.get(1)?,
        organization_id: row.get(2)?,
        account_epoch: row.get(3)?,
        label: row.get(4)?,
        client_kind: row.get(5)?,
        project_id: row.get(6)?,
        thread_id: row.get(7)?,
        workspace_path: row.get(8)?,
        policy: serde_json::from_str(&policy).map_err(|e| {
            rusqlite::Error::FromSqlConversionFailure(9, rusqlite::types::Type::Text, Box::new(e))
        })?,
        grant_revision: row.get(10)?,
        expires_at_ms: row.get(11)?,
        revoked_at_ms: row.get(12)?,
        created_at_ms: row.get(13)?,
    })
}
pub(super) fn client(connection: &Connection, id: &str) -> Result<Option<McpClient>, String> {
    connection
        .query_row(
            &format!("SELECT {COLUMNS} FROM mcp_clients WHERE connection_id=?1"),
            [id],
            read,
        )
        .optional()
        .map_err(db_error)
}
pub(super) fn canonical(path: &str) -> Result<String, String> {
    let path =
        std::fs::canonicalize(path).map_err(|_| "That checkout is unavailable.".to_string())?;
    if !path.is_dir() {
        return Err("That checkout is unavailable.".into());
    }
    path.to_str()
        .map(str::to_owned)
        .ok_or_else(|| "That checkout path is invalid.".into())
}
pub(super) fn owned_checkout(
    connection: &Connection,
    request: &NewMcpClient,
) -> Result<String, String> {
    let path = canonical(&request.workspace_path)?;
    if !checkout_matches(
        connection,
        &request.user_id,
        &request.project_id,
        &request.thread_id,
        &path,
    )? {
        return Err("Choose one active checkout owned by this account.".into());
    }
    Ok(path)
}
pub(super) fn checkout_matches(
    connection: &Connection,
    user: &str,
    project: &str,
    thread: &str,
    path: &str,
) -> Result<bool, String> {
    let mut query=connection.prepare("SELECT t.id,r.id,COALESCE(t.worktree_path,r.path)
        FROM threads AS t JOIN repositories AS r ON r.id=t.repository_id
        WHERE t.user_id=?1 AND r.user_id=?1
          AND t.deleted_at IS NULL AND r.deleted_at IS NULL AND t.state='active' AND t.kind='repository'
        LIMIT 513").map_err(db_error)?;
    let candidates: Vec<(String, String, String)> = query
        .query_map(params![user], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get(2)?))
        })
        .map_err(db_error)?
        .collect::<Result<_, _>>()
        .map_err(db_error)?;
    if candidates.len() > 512 || canonical(path).ok().as_deref() != Some(path) {
        return Ok(false);
    }
    let matching: Vec<(&str, &str)> = candidates
        .iter()
        .filter(|(_, _, stored)| canonical(stored).ok().as_deref() == Some(path))
        .map(|(id, repo, _)| (id.as_str(), repo.as_str()))
        .collect();
    Ok(matching == [(thread, project)])
}

pub(super) fn policy_json(policy: &ExternalPolicy) -> Result<String, String> {
    const TOOLSETS: &[&str] = &[
        "browser",
        "computer",
        "canvas",
        "video",
        "artifacts",
        "memory",
        "swarm",
    ];
    if policy.toolsets.is_empty()
        || policy.toolsets.len() > TOOLSETS.len()
        || policy
            .toolsets
            .iter()
            .any(|set| !TOOLSETS.contains(&set.as_str()))
    {
        return Err("Choose at least one supported tool group.".into());
    }
    let mut policy = policy.clone();
    policy.toolsets.sort();
    policy.toolsets.dedup();
    serde_json::to_string(&policy).map_err(|e| e.to_string())
}
impl Store {
    pub fn mcp_client_create(&self, request: NewMcpClient) -> Result<McpClient, String> {
        self.mcp_client_save(request, false)
    }
    pub fn mcp_client_reapprove(&self, request: NewMcpClient) -> Result<McpClient, String> {
        self.mcp_client_save(request, true)
    }
    fn mcp_client_save(&self, request: NewMcpClient, replacing: bool) -> Result<McpClient, String> {
        if request.label.trim().is_empty()
            || request.label.len() > 100
            || request.credential_hash.len() != 64
            || !request
                .credential_hash
                .bytes()
                .all(|b| b.is_ascii_hexdigit())
            || request.expires_at_ms <= request.now_ms
            || request.account_epoch > i64::MAX as u64
        {
            return Err("The connection approval is invalid.".into());
        }
        let policy = policy_json(&request.policy)?;
        let mut guard = self.lock_connection()?;
        let tx = guard
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let path = owned_checkout(&tx, &request)?;
        if replacing {
            let existing =
                client(&tx, &request.connection_id)?.ok_or("That connection is unavailable.")?;
            if existing.user_id != request.user_id
                || existing.organization_id != request.organization_id
            {
                return Err("That connection is unavailable.".into());
            }
            super::lifecycle::end_connection(&tx, &request.connection_id, request.now_ms)?;
            tx.execute("UPDATE mcp_clients SET credential_hash=?2,account_epoch=?3,label=?4,client_kind=?5,
                project_id=?6,thread_id=?7,workspace_path=?8,policy_json=?9,expires_at_ms=?10,
                grant_revision=grant_revision+1,revoked_at_ms=NULL WHERE connection_id=?1",
                params![request.connection_id,request.credential_hash,request.account_epoch,request.label.trim(),request.client_kind,
                    request.project_id,request.thread_id,path,policy,request.expires_at_ms]).map_err(db_error)?;
        } else {
            let count: i64 = tx
                .query_row(
                    "SELECT COUNT(*) FROM mcp_clients WHERE user_id=?1 AND revoked_at_ms IS NULL AND expires_at_ms>?2",
                    params![request.user_id,request.now_ms],
                    |r| r.get(0),
                )
                .map_err(db_error)?;
            if count >= 64 {
                return Err("Remove an unused connection before adding another.".into());
            }
            tx.execute("INSERT INTO mcp_clients(connection_id,credential_hash,user_id,organization_id,account_epoch,
                label,client_kind,project_id,thread_id,workspace_path,policy_json,expires_at_ms,created_at_ms)
                VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13)",
                params![request.connection_id,request.credential_hash,request.user_id,request.organization_id,request.account_epoch,
                    request.label.trim(),request.client_kind,request.project_id,request.thread_id,path,policy,request.expires_at_ms,request.now_ms]).map_err(db_error)?;
        }
        let result =
            client(&tx, &request.connection_id)?.ok_or("The connection could not be saved.")?;
        tx.commit().map_err(db_error)?;
        Ok(result)
    }
    pub fn mcp_client_list(
        &self,
        user_id: &str,
        organization_id: &str,
    ) -> Result<Vec<McpClient>, String> {
        let guard = self.lock_connection()?;
        let mut query=guard.prepare(&format!("SELECT {COLUMNS} FROM mcp_clients WHERE user_id=?1 AND organization_id=?2 ORDER BY (revoked_at_ms IS NULL AND expires_at_ms>?3) DESC,created_at_ms DESC LIMIT 128")).map_err(db_error)?;
        let rows = query
            .query_map(
                params![
                    user_id,
                    organization_id,
                    chrono::Utc::now().timestamp_millis()
                ],
                read,
            )
            .map_err(db_error)?;
        rows.collect::<Result<_, _>>().map_err(db_error)
    }
}
