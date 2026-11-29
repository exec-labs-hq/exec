//! Conversation capabilities: proof of which conversation is calling a tool.
//!
//! A path says where a process runs, never who it is, so a report cannot be
//! authorized by one. Each started session gets a random secret that only its
//! own process holds. Exec stores the secret's SHA-256, never the secret.

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
mod revoke;

use rusqlite::{params, OptionalExtension};
use sha2::{Digest, Sha256};

use super::{db_error, Store};
use crate::orchestration::types::OrchestrationAccess;
pub(in crate::store) mod personal_workers;

/// Who a verified token is.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConversationScope {
    pub user_id: String,
    pub thread_id: String,
    pub conversation_id: String,
    pub run_id: Option<String>,
    /// Which orchestration tools this session may use, fixed when it was verified.
    pub orchestration: OrchestrationAccess,
    /// The stored digest, an opaque id for rechecking this exact capability.
    pub capability_id: String,
}

/// What a new capability is for: the Run it may report for, the orchestration
/// tools it may use, and until when.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CapabilityGrant {
    pub run_id: Option<String>,
    pub orchestration: OrchestrationAccess,
    pub deadline_at_ms: i64,
}

/// Capabilities outlive their pursuit by this much, so a report that is
/// retried just after the deadline still finds its answer.
pub const CAPABILITY_GRACE_MS: i64 = 15 * 60 * 1000;
const MAX_CAPABILITY_MS: i64 = 12 * 60 * 60 * 1000;

/// A capability is live until it is revoked or expires, and a `readback` one only
/// until its own, earlier deadline. Binds `?2` as the current time.
const LIVE: &str = "revoked_at_ms IS NULL AND expires_at_ms > ?2
    AND (orchestration <> 'readback' OR readback_until_ms > ?2)
    AND (external_session_id IS NULL OR EXISTS(
      SELECT 1 FROM mcp_external_sessions AS external_session
      JOIN mcp_clients AS client ON client.connection_id=external_session.connection_id
      WHERE external_session.session_id=external_session_id
        AND external_session.ended_at_ms IS NULL AND external_session.expires_at_ms>?2
        AND client.revoked_at_ms IS NULL AND client.expires_at_ms>?2
        AND client.grant_revision=external_session.grant_revision))";

fn digest(secret: &str) -> String {
    format!("{:x}", Sha256::digest(secret.as_bytes()))
}

fn new_secret() -> Result<String, String> {
    let mut bytes = [0_u8; 32];
    getrandom::getrandom(&mut bytes)
        .map_err(|_| "No secure random source is available.".to_string())?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

impl Store {
    /// Issue a capability for one conversation and return its secret once.
    ///
    /// An upsert keyed by conversation: replaying a start issues a fresh secret
    /// and the previous one stops working, so only the process that actually
    /// received the latest one can call.
    pub fn issue_conversation_capability(
        &self,
        user_id: &str,
        thread_id: &str,
        conversation_id: &str,
        grant: &CapabilityGrant,
        now_ms: i64,
    ) -> Result<String, String> {
        issue_in(
            &*self.lock_connection()?,
            user_id,
            thread_id,
            conversation_id,
            grant,
            now_ms,
        )
    }

    /// The scope a token proves, or nothing for an unknown, expired, or revoked one.
    pub fn verify_conversation_capability(
        &self,
        secret: &str,
        now_ms: i64,
    ) -> Result<Option<ConversationScope>, String> {
        let hash = digest(secret);
        let scope = self
            .lock_connection()?
            .query_row(
                &format!(
                    "SELECT user_id,thread_id,conversation_id,run_id,orchestration
                     FROM mcp_conversation_capabilities WHERE token_sha256=?1 AND {LIVE}"
                ),
                params![hash, now_ms],
                |row| {
                    let access: String = row.get(4)?;
                    Ok(ConversationScope {
                        user_id: row.get(0)?,
                        thread_id: row.get(1)?,
                        conversation_id: row.get(2)?,
                        run_id: row.get(3)?,
                        orchestration: OrchestrationAccess::parse(&access).ok_or_else(|| {
                            rusqlite::Error::FromSqlConversionFailure(
                                4,
                                rusqlite::types::Type::Text,
                                format!("unknown orchestration access '{access}'").into(),
                            )
                        })?,
                        capability_id: hash.clone(),
                    })
                },
            )
            .optional()
            .map_err(db_error)?;
        Ok(scope.filter(|scope| self.conversation_external_session(scope, now_ms).is_ok()))
    }

    /// Whether a previously verified capability still holds. Checked on every call.
    ///
    /// A session keeps the orchestration access it was verified with, so it holds
    /// only while the stored access is still that one. When a finished worker's
    /// capability moves to `readback`, every session that saw the old access
    /// loses its tools at once, and only a new session sees `readback`.
    pub fn conversation_capability_valid(&self, scope: &ConversationScope, now_ms: i64) -> bool {
        let Ok(connection) = self.lock_connection() else {
            return false;
        };
        let valid=connection
            .query_row(
                &format!(
                    "SELECT EXISTS(SELECT 1 FROM mcp_conversation_capabilities
                     WHERE token_sha256=?1 AND conversation_id=?3 AND orchestration=?4 AND user_id=?5 AND thread_id=?6 AND run_id IS ?7 AND {LIVE})"
                ),
                params![
                    scope.capability_id,
                    now_ms,
                    scope.conversation_id,
                    scope.orchestration.as_str(),
                    scope.user_id,scope.thread_id,scope.run_id
                ],
                |row| row.get(0),
            )
            .unwrap_or(false);
        drop(connection);
        valid && self.conversation_external_session(scope, now_ms).is_ok()
    }

    /// A Loop capability controls only the Run's parent conversation, never a child.
    /// Recheck the current grant as well as identity at the provider boundary.
    pub fn conversation_controls_loop_run(&self, scope: &ConversationScope, now_ms: i64) -> bool {
        if scope.run_id.is_none() || scope.orchestration == OrchestrationAccess::Readback {
            return false;
        }
        let Ok(connection) = self.lock_connection() else {
            return false;
        };
        connection
            .query_row(
                &format!(
                    "SELECT EXISTS(SELECT 1 FROM mcp_conversation_capabilities AS capability
                 WHERE capability.token_sha256=?1 AND {LIVE}
                   AND capability.user_id=?3 AND capability.thread_id=?4
                   AND capability.conversation_id=?5 AND capability.run_id=?6
                   AND capability.orchestration=?7
                   AND EXISTS(SELECT 1 FROM runs AS run WHERE run.id=capability.run_id
                     AND run.user_id=?3 AND run.loop_id IS NOT NULL
                     AND ((run.thread_id=?4 AND run.parent_conversation_id=?5)
                          OR (run.parent_conversation_id IS NULL AND (run.thread_id IS NULL OR run.thread_id=?4)
                              AND EXISTS(SELECT 1 FROM agent_start_requests AS s
                                         WHERE s.idempotency_key=('loop-run:'||run.id||':'||run.start_attempt)
                                           AND s.user_id=?3 AND s.thread_id=?4 AND s.conversation_id=?5
                                           AND s.closed_at_ms IS NULL AND s.stop_requested_at_ms IS NULL AND s.state<>'failed')))))"
                ),
                params![scope.capability_id, now_ms, scope.user_id, scope.thread_id, scope.conversation_id, scope.run_id, scope.orchestration.as_str()],
                |row| row.get(0),
            )
            .unwrap_or(false)
    }

    /// Move a finished worker's capability to `readback` until `until_ms`.
    ///
    /// Only a capability that is live with `member` or `delegate` access moves, so
    /// a repeat of this call changes nothing. Returns whether it moved.
    pub fn downgrade_conversation_capability_to_readback(
        &self,
        conversation_id: &str,
        until_ms: i64,
    ) -> Result<bool, String> {
        downgrade_to_readback(&*self.lock_connection()?, conversation_id, until_ms)
    }

    /// End a capability when its session closes. Idempotent.
    pub fn revoke_conversation_capability(
        &self,
        conversation_id: &str,
        now_ms: i64,
    ) -> Result<(), String> {
        self.lock_connection()?
            .execute(
                "UPDATE mcp_conversation_capabilities SET revoked_at_ms=COALESCE(revoked_at_ms,?2)
                 WHERE conversation_id=?1",
                params![conversation_id, now_ms],
            )
            .map_err(db_error)?;
        Ok(())
    }
}

/// [`Store::issue_conversation_capability`] on a connection the caller already
/// holds, so a bind can issue the capability in the same transaction.
pub(super) fn issue_in(
    connection: &rusqlite::Connection,
    user_id: &str,
    thread_id: &str,
    conversation_id: &str,
    grant: &CapabilityGrant,
    now_ms: i64,
) -> Result<String, String> {
    let external =
        super::mcp_clients::capability_lineage(connection, grant.run_id.as_deref(), now_ms)?;
    let secret = new_secret()?;
    let expires_at_ms = (grant.deadline_at_ms.saturating_add(CAPABILITY_GRACE_MS))
        .min(now_ms.saturating_add(MAX_CAPABILITY_MS))
        .min(external.as_ref().map_or(i64::MAX, |(_, expires)| *expires));
    connection
        .execute(
            "INSERT INTO mcp_conversation_capabilities(
               conversation_id,token_sha256,user_id,thread_id,run_id,orchestration,
               issued_at_ms,expires_at_ms,external_session_id)
             VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)
             ON CONFLICT(conversation_id) DO UPDATE SET
               token_sha256=excluded.token_sha256,user_id=excluded.user_id,
               thread_id=excluded.thread_id,run_id=excluded.run_id,
               orchestration=excluded.orchestration,readback_until_ms=NULL,
               issued_at_ms=excluded.issued_at_ms,expires_at_ms=excluded.expires_at_ms,
               revoked_at_ms=NULL,external_session_id=excluded.external_session_id",
            params![
                conversation_id,
                digest(&secret),
                user_id,
                thread_id,
                grant.run_id,
                grant.orchestration.as_str(),
                now_ms,
                expires_at_ms,
                external.as_ref().map(|(id, _)| id),
            ],
        )
        .map_err(db_error)?;
    if grant.orchestration == OrchestrationAccess::Delegate {
        if let Some(run_id) = grant.run_id.as_deref() {
            super::orchestration::ensure_run_root_in(
                connection,
                thread_id,
                conversation_id,
                run_id,
                now_ms,
            )?;
        }
    }
    Ok(secret)
}

/// [`Store::downgrade_conversation_capability_to_readback`] on a connection the
/// caller already holds, so a transaction can move the capability with its own writes.
pub(super) fn downgrade_to_readback(
    connection: &rusqlite::Connection,
    conversation_id: &str,
    until_ms: i64,
) -> Result<bool, String> {
    let moved = connection
        .execute(
            "UPDATE mcp_conversation_capabilities
             SET orchestration='readback', readback_until_ms=?2
             WHERE conversation_id=?1 AND revoked_at_ms IS NULL
               AND orchestration IN ('member','delegate')",
            params![conversation_id, until_ms],
        )
        .map_err(db_error)?;
    Ok(moved == 1)
}

#[cfg(test)]
#[path = "mcp_capabilities_tests.rs"]
mod tests;
