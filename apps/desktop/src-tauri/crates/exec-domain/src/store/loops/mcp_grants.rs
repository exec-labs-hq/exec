//! Owner-scoped custom MCP server grants per Loop and Run sandbox artifacts.

use rusqlite::{params, Connection, OptionalExtension, Row, TransactionBehavior};
use serde::{Deserialize, Serialize};

use super::super::{db_error, Store};
use super::loop_rows::read_loop;

const CONFLICT_ERR: &str = "This MCP grant changed since you loaded it. Reload and try again.";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LoopMcpTransport {
    Http,
    Stdio,
}

impl LoopMcpTransport {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Http => "http",
            Self::Stdio => "stdio",
        }
    }
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "http" => Some(Self::Http),
            "stdio" => Some(Self::Stdio),
            _ => None,
        }
    }
}

pub use super::sandbox_runs::SandboxExportState;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoopMcpGrant {
    pub id: String,
    pub user_id: String,
    pub loop_id: String,
    pub server_id: String,
    pub transport: LoopMcpTransport,
    pub endpoint_or_command: String,
    pub args: Vec<String>,
    pub allowed_effects: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub secret_ref: Option<String>,
    pub version: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub revoked_at_ms: Option<i64>,
    pub created_at_ms: i64,
    pub updated_at_ms: i64,
}

#[derive(Debug, Clone)]
pub struct UpsertLoopMcpGrant<'a> {
    pub id: Option<&'a str>,
    pub user_id: &'a str,
    pub loop_id: &'a str,
    pub server_id: &'a str,
    pub transport: LoopMcpTransport,
    pub endpoint_or_command: &'a str,
    pub args: &'a [String],
    pub allowed_effects: &'a [String],
    pub secret_ref: Option<&'a str>,
    pub expected_version: Option<i64>,
    pub now_ms: i64,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct InitialLoopMcpGrant {
    server_id: String,
    transport: LoopMcpTransport,
    endpoint_or_command: String,
    #[serde(default)]
    args: Vec<String>,
    #[serde(default)]
    allowed_effects: Vec<String>,
}

pub(super) const INVALID_GRANT: &str = "Loop MCP grant input is not valid.";
const MAX_GRANTS_PER_LOOP: usize = 100;

pub(super) fn insert_initial_grants(
    tx: &Connection,
    user_id: &str,
    loop_id: &str,
    grants: &[InitialLoopMcpGrant],
    now_ms: i64,
) -> Result<(), String> {
    if grants.len() > MAX_GRANTS_PER_LOOP {
        return Err(INVALID_GRANT.into());
    }
    let mut seen = std::collections::HashSet::new();
    for grant in grants {
        if !seen.insert(grant.server_id.as_str()) {
            return Err(INVALID_GRANT.into());
        }
        upsert_grant_in_transaction(
            tx,
            &UpsertLoopMcpGrant {
                id: None,
                user_id,
                loop_id,
                server_id: &grant.server_id,
                transport: grant.transport,
                endpoint_or_command: &grant.endpoint_or_command,
                args: &grant.args,
                allowed_effects: &grant.allowed_effects,
                secret_ref: None,
                expected_version: None,
                now_ms,
            },
        )?;
    }
    Ok(())
}

fn row_to_grant(row: &Row<'_>) -> rusqlite::Result<LoopMcpGrant> {
    let bad = |idx| {
        rusqlite::Error::FromSqlConversionFailure(idx, rusqlite::types::Type::Text, "grant".into())
    };
    Ok(LoopMcpGrant {
        id: row.get(0)?,
        user_id: row.get(1)?,
        loop_id: row.get(2)?,
        server_id: row.get(3)?,
        transport: LoopMcpTransport::parse(&row.get::<_, String>(4)?).ok_or_else(|| bad(4))?,
        endpoint_or_command: row.get(5)?,
        args: serde_json::from_str(&row.get::<_, String>(6)?).map_err(|_| bad(6))?,
        allowed_effects: serde_json::from_str(&row.get::<_, String>(7)?).map_err(|_| bad(7))?,
        secret_ref: row.get(8)?,
        version: row.get(9)?,
        revoked_at_ms: row.get(10)?,
        created_at_ms: row.get(11)?,
        updated_at_ms: row.get(12)?,
    })
}

fn query_grants(
    conn: &Connection,
    user_id: &str,
    loop_id: &str,
    active_only: bool,
) -> Result<Vec<LoopMcpGrant>, String> {
    let filter = if active_only {
        "AND g.revoked_at_ms IS NULL"
    } else {
        ""
    };
    let sql = format!(
        "SELECT g.id,g.user_id,g.loop_id,g.server_id,g.transport,g.endpoint_or_command,
                g.args_json,g.allowed_effects_json,g.secret_ref,g.version,g.revoked_at_ms,g.created_at_ms,g.updated_at_ms
         FROM loop_mcp_grants AS g
         JOIN loops AS lp ON lp.id=g.loop_id AND lp.user_id=g.user_id AND lp.archived_at_ms IS NULL
         JOIN repositories AS r ON r.id=lp.repository_id AND r.user_id=g.user_id AND r.deleted_at IS NULL
         WHERE g.user_id=?1 AND g.loop_id=?2 {filter} ORDER BY g.server_id ASC LIMIT {MAX_GRANTS_PER_LOOP}"
    );
    let mut stmt = conn.prepare(&sql).map_err(db_error)?;
    let rows = stmt
        .query_map(params![user_id, loop_id], row_to_grant)
        .map_err(db_error)?;
    rows.collect::<rusqlite::Result<Vec<_>>>().map_err(db_error)
}

fn upsert_grant_in_transaction(
    tx: &Connection,
    req: &UpsertLoopMcpGrant<'_>,
) -> Result<(), String> {
    let valid_id = !req.server_id.is_empty()
        && req.server_id.len() <= 64
        && req
            .server_id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'));
    let target = req.endpoint_or_command.trim();
    if !valid_id
        || target.is_empty()
        || target.len() > 2048
        || req.args.len() > 64
        || req.args.iter().any(|a| a.len() > 1024)
        || req.allowed_effects.len() > 32
        || req
            .allowed_effects
            .iter()
            .any(|e| e.trim().is_empty() || e.len() > 64)
        || req
            .secret_ref
            .is_some_and(|s| s.trim().is_empty() || s.len() > 256)
    {
        return Err(INVALID_GRANT.into());
    }
    let args_json = serde_json::to_string(req.args).map_err(|_| INVALID_GRANT)?;
    let effects_json = serde_json::to_string(req.allowed_effects).map_err(|_| INVALID_GRANT)?;
    read_loop(tx, req.user_id, req.loop_id)?
        .filter(|lp| lp.archived_at_ms.is_none())
        .ok_or("Loop is unavailable.")?;
    let current: Option<(String, i64)> = tx.query_row(
        "SELECT id,version FROM loop_mcp_grants WHERE user_id=?1 AND loop_id=?2 AND server_id=?3",
        params![req.user_id, req.loop_id, req.server_id],
        |row| Ok((row.get(0)?, row.get(1)?)),
    ).optional().map_err(db_error)?;
    match (current, req.expected_version) {
        (None, None) => {
            let id = req
                .id
                .map(str::to_owned)
                .unwrap_or_else(|| format!("lmg_{}", uuid::Uuid::new_v4()));
            tx.execute(
                "INSERT INTO loop_mcp_grants(id,user_id,loop_id,server_id,transport,endpoint_or_command,args_json,allowed_effects_json,secret_ref,version,revoked_at_ms,created_at_ms,updated_at_ms) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,1,NULL,?10,?10)",
                params![id, req.user_id, req.loop_id, req.server_id, req.transport.as_str(), target, args_json, effects_json, req.secret_ref, req.now_ms],
            ).map_err(db_error)?;
        }
        (Some((id, version)), Some(expected)) if version == expected => {
            tx.execute(
                "UPDATE loop_mcp_grants SET transport=?2,endpoint_or_command=?3,args_json=?4,allowed_effects_json=?5,secret_ref=?6,revoked_at_ms=NULL,version=version+1,updated_at_ms=?7 WHERE id=?1",
                params![id, req.transport.as_str(), target, args_json, effects_json, req.secret_ref, req.now_ms],
            ).map_err(db_error)?;
        }
        _ => return Err(CONFLICT_ERR.into()),
    }
    Ok(())
}

impl Store {
    pub fn list_loop_mcp_grants(
        &self,
        user_id: &str,
        loop_id: &str,
    ) -> Result<Vec<LoopMcpGrant>, String> {
        let conn = self.lock_connection()?;
        query_grants(&conn, user_id, loop_id, false)
    }

    pub fn active_loop_mcp_grants(
        &self,
        user_id: &str,
        loop_id: &str,
    ) -> Result<Vec<LoopMcpGrant>, String> {
        let conn = self.lock_connection()?;
        query_grants(&conn, user_id, loop_id, true)
    }

    pub fn upsert_loop_mcp_grant(
        &self,
        req: &UpsertLoopMcpGrant<'_>,
    ) -> Result<LoopMcpGrant, String> {
        let mut conn = self.lock_connection()?;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        upsert_grant_in_transaction(&tx, req)?;
        let saved = query_grants(&tx, req.user_id, req.loop_id, false)?
            .into_iter()
            .find(|g| g.server_id == req.server_id)
            .ok_or("Loop MCP grant was not persisted.")?;
        tx.commit().map_err(db_error)?;
        Ok(saved)
    }

    pub fn revoke_loop_mcp_grant(
        &self,
        user_id: &str,
        loop_id: &str,
        server_id: &str,
        expected_version: Option<i64>,
        now_ms: i64,
    ) -> Result<Option<LoopMcpGrant>, String> {
        let mut conn = self.lock_connection()?;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let Some(existing) = query_grants(&tx, user_id, loop_id, false)?
            .into_iter()
            .find(|g| g.server_id == server_id)
        else {
            return Ok(None);
        };
        if expected_version.is_some_and(|exp| exp != existing.version) {
            return Err(CONFLICT_ERR.into());
        }
        if existing.revoked_at_ms.is_none() {
            tx.execute("UPDATE loop_mcp_grants SET revoked_at_ms=?2,version=version+1,updated_at_ms=?2 WHERE id=?1", params![existing.id, now_ms]).map_err(db_error)?;
        }
        let updated = query_grants(&tx, user_id, loop_id, false)?
            .into_iter()
            .find(|g| g.server_id == server_id);
        tx.commit().map_err(db_error)?;
        Ok(updated)
    }
}
