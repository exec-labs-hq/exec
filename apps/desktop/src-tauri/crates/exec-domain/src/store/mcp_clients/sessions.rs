use super::{registrations, ExternalSession, OpenExternalSession};
use crate::store::{db_error, Store};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};

pub(in crate::store) fn session(
    connection: &Connection,
    id: &str,
    now_ms: i64,
) -> Result<Option<ExternalSession>, String> {
    let facts:Option<(String,u64,String,i64,Option<String>)>=connection.query_row(
        "SELECT connection_id,grant_revision,policy_json,expires_at_ms,run_id FROM mcp_external_sessions
         WHERE session_id=?1 AND ended_at_ms IS NULL AND expires_at_ms>?2",params![id,now_ms],
        |r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?))).optional().map_err(db_error)?;
    let Some((connection_id, revision, policy, expires_at_ms, run_id)) = facts else {
        return Ok(None);
    };
    let Some(client) = registrations::client(connection, &connection_id)? else {
        return Ok(None);
    };
    if !registrations::checkout_matches(
        connection,
        &client.user_id,
        &client.project_id,
        &client.thread_id,
        &client.workspace_path,
    )? || client.revoked_at_ms.is_some()
        || client.grant_revision != revision
        || client.expires_at_ms <= now_ms
    {
        return Ok(None);
    }
    if let Some(run_id) = &run_id {
        let open: bool = connection
            .query_row(
                "SELECT phase<>'settled' AND children_closed_at_ms IS NULL FROM runs WHERE id=?1",
                [run_id],
                |r| r.get(0),
            )
            .optional()
            .map_err(db_error)?
            .unwrap_or(false);
        if !open {
            return Ok(None);
        }
    }
    Ok(Some(ExternalSession {
        session_id: id.into(),
        actor_id: format!("external:{id}"),
        connection_id,
        user_id: client.user_id,
        organization_id: client.organization_id,
        account_epoch: client.account_epoch,
        project_id: client.project_id,
        thread_id: client.thread_id,
        workspace_path: client.workspace_path,
        policy: serde_json::from_str(&policy).map_err(|e| e.to_string())?,
        grant_revision: revision,
        expires_at_ms,
        run_id,
    }))
}
impl Store {
    pub fn open_external_session(
        &self,
        request: OpenExternalSession,
    ) -> Result<ExternalSession, String> {
        let path = registrations::canonical(&request.workspace_path)?;
        let mut guard = self.lock_connection()?;
        let tx = guard
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let client = registrations::client(&tx, &request.connection_id)?
            .ok_or("Approve this connection in Exec Settings.")?;
        let hash: String = tx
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
            || client.organization_id != request.organization_id
            || client.account_epoch != request.account_epoch
            || client.revoked_at_ms.is_some()
            || client.expires_at_ms <= request.now_ms
            || client.workspace_path != path
        {
            return Err("Approve this connection again in Exec Settings.".into());
        }
        let owned:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM threads AS t JOIN repositories AS r ON r.id=t.repository_id
            WHERE t.id=?1 AND r.id=?2 AND t.user_id=?3 AND r.user_id=?3 AND t.deleted_at IS NULL
            AND r.deleted_at IS NULL AND t.state='active')",params![client.thread_id,client.project_id,client.user_id],|r|r.get(0)).map_err(db_error)?;
        if !owned {
            return Err("That checkout is unavailable.".into());
        }
        let active:i64=tx.query_row("SELECT COUNT(*) FROM mcp_external_sessions WHERE connection_id=?1 AND ended_at_ms IS NULL AND expires_at_ms>?2",params![client.connection_id,request.now_ms],|r|r.get(0)).map_err(db_error)?;
        let global:i64=tx.query_row("SELECT COUNT(*) FROM mcp_external_sessions WHERE ended_at_ms IS NULL AND expires_at_ms>?1",[request.now_ms],|r|r.get(0)).map_err(db_error)?;
        if global >= 256 {
            return Err("Exec has reached its active session limit.".into());
        }
        if active >= 8 {
            return Err("This connection already has eight active sessions.".into());
        }
        let requested = request.requested_policy;
        if requested.toolsets.is_empty()
            || requested
                .toolsets
                .iter()
                .any(|set| !client.policy.toolsets.contains(set))
        {
            return Err("This connection does not allow the requested tool groups.".into());
        }
        let mut policy = client.policy.clone();
        policy.toolsets = requested.toolsets;
        policy.toolsets.sort();
        policy.toolsets.dedup();
        policy.allow_write &= requested.allow_write;
        policy.allow_external &= requested.allow_external;
        policy.personal_memory &= requested.personal_memory;
        let session_id = uuid::Uuid::new_v4().to_string();
        // A session lasts at most twelve hours; reconnect creates a new identity.
        let expires = client
            .expires_at_ms
            .min(request.now_ms.saturating_add(43_200_000));
        tx.execute("INSERT INTO mcp_external_sessions(session_id,connection_id,grant_revision,policy_json,expires_at_ms,created_at_ms)
            VALUES(?1,?2,?3,?4,?5,?6)",params![session_id,client.connection_id,client.grant_revision,
                serde_json::to_string(&policy).map_err(|e|e.to_string())?,expires,request.now_ms]).map_err(db_error)?;
        if policy.has("swarm") {
            super::control::ensure_control_in(
                &tx,
                &session_id,
                "External agent session",
                request.now_ms,
            )?;
        }
        let result =
            session(&tx, &session_id, request.now_ms)?.ok_or("The session could not start.")?;
        tx.commit().map_err(db_error)?;
        Ok(result)
    }
    pub fn validate_external_session(
        &self,
        session_id: &str,
        user_id: &str,
        organization_id: &str,
        account_epoch: u64,
        grant_revision: u64,
        now_ms: i64,
    ) -> Result<Option<ExternalSession>, String> {
        let guard = self.lock_connection()?;
        Ok(session(&guard, session_id, now_ms)?.filter(|session| {
            session.user_id == user_id
                && session.organization_id == organization_id
                && session.account_epoch == account_epoch
                && session.grant_revision == grant_revision
        }))
    }
}

impl Store {
    /// The original external grant ceiling follows every real child conversation.
    pub fn conversation_external_session(
        &self,
        scope: &crate::store::mcp_capabilities::ConversationScope,
        now_ms: i64,
    ) -> Result<Option<ExternalSession>, String> {
        let guard = self.lock_connection()?;
        let lineage: Option<Option<String>> = guard
            .query_row(
                "SELECT external_session_id FROM mcp_conversation_capabilities
            WHERE conversation_id=?1 AND token_sha256=?2",
                params![scope.conversation_id, scope.capability_id],
                |r| r.get(0),
            )
            .optional()
            .map_err(db_error)?;
        match lineage {
            Some(None) => Ok(None),
            Some(Some(id)) => session(&guard, &id, now_ms)?
                .map(Some)
                .ok_or_else(|| "This external session has ended.".into()),
            None => Err("That agent capability is unavailable.".into()),
        }
    }
}
impl Store {
    pub fn mcp_client_active_session_count(
        &self,
        connection_id: &str,
        now_ms: i64,
    ) -> Result<i64, String> {
        self.lock_connection()?
            .query_row(
                "SELECT COUNT(*) FROM mcp_external_sessions
            WHERE connection_id=?1 AND ended_at_ms IS NULL AND expires_at_ms>?2",
                params![connection_id, now_ms],
                |r| r.get(0),
            )
            .map_err(db_error)
    }
}

pub(in crate::store) fn capability_lineage(
    connection: &Connection,
    run_id: Option<&str>,
    now_ms: i64,
) -> Result<Option<(String, i64)>, String> {
    let external: Option<(String, i64)> = connection
        .query_row(
            "SELECT session_id,expires_at_ms FROM mcp_external_sessions WHERE run_id=?1",
            params![run_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(db_error)?;
    if let Some((id, _)) = &external {
        if session(connection, id, now_ms)?.is_none() {
            return Err("This external session has ended.".into());
        }
    }
    Ok(external)
}
