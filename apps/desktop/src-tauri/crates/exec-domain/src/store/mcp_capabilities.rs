//! Conversation capabilities: proof of which conversation is calling a tool.
//!
//! A path says where a process runs, never who it is, so a report cannot be
//! authorized by one. Each started session gets a random secret that only its
//! own process holds. Exec stores the secret's SHA-256, never the secret.

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use rusqlite::{params, OptionalExtension};
use sha2::{Digest, Sha256};

use super::{db_error, Store};

/// Who a verified token is.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConversationScope {
    pub user_id: String,
    pub thread_id: String,
    pub conversation_id: String,
    pub run_id: Option<String>,
    /// The stored digest, an opaque id for rechecking this exact capability.
    pub capability_id: String,
}

/// What a new capability is for: the Run it may report for, and until when.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CapabilityGrant {
    pub run_id: Option<String>,
    pub deadline_at_ms: i64,
}

/// Capabilities outlive their pursuit by this much, so a report that is
/// retried just after the deadline still finds its answer.
pub const CAPABILITY_GRACE_MS: i64 = 15 * 60 * 1000;
const MAX_CAPABILITY_MS: i64 = 12 * 60 * 60 * 1000;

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
        run_id: Option<&str>,
        pursuit_deadline_at_ms: i64,
        now_ms: i64,
    ) -> Result<String, String> {
        let secret = new_secret()?;
        let expires_at_ms =
            (pursuit_deadline_at_ms + CAPABILITY_GRACE_MS).min(now_ms + MAX_CAPABILITY_MS);
        self.lock_connection()?
            .execute(
                "INSERT INTO mcp_conversation_capabilities(
                   conversation_id,token_sha256,user_id,thread_id,run_id,issued_at_ms,expires_at_ms)
                 VALUES(?1,?2,?3,?4,?5,?6,?7)
                 ON CONFLICT(conversation_id) DO UPDATE SET
                   token_sha256=excluded.token_sha256,user_id=excluded.user_id,
                   thread_id=excluded.thread_id,run_id=excluded.run_id,
                   issued_at_ms=excluded.issued_at_ms,expires_at_ms=excluded.expires_at_ms,
                   revoked_at_ms=NULL",
                params![
                    conversation_id,
                    digest(&secret),
                    user_id,
                    thread_id,
                    run_id,
                    now_ms,
                    expires_at_ms
                ],
            )
            .map_err(db_error)?;
        Ok(secret)
    }

    /// The scope a token proves, or nothing for an unknown, expired, or revoked one.
    pub fn verify_conversation_capability(
        &self,
        secret: &str,
        now_ms: i64,
    ) -> Result<Option<ConversationScope>, String> {
        let hash = digest(secret);
        self.lock_connection()?
            .query_row(
                "SELECT user_id,thread_id,conversation_id,run_id FROM mcp_conversation_capabilities
                 WHERE token_sha256=?1 AND revoked_at_ms IS NULL AND expires_at_ms>?2",
                params![hash, now_ms],
                |row| {
                    Ok(ConversationScope {
                        user_id: row.get(0)?,
                        thread_id: row.get(1)?,
                        conversation_id: row.get(2)?,
                        run_id: row.get(3)?,
                        capability_id: hash.clone(),
                    })
                },
            )
            .optional()
            .map_err(db_error)
    }

    /// Whether a previously verified capability still holds. Checked on every call.
    pub fn conversation_capability_valid(&self, scope: &ConversationScope, now_ms: i64) -> bool {
        let Ok(connection) = self.lock_connection() else {
            return false;
        };
        connection
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM mcp_conversation_capabilities
                   WHERE token_sha256=?1 AND conversation_id=?2 AND revoked_at_ms IS NULL AND expires_at_ms>?3)",
                params![scope.capability_id, scope.conversation_id, now_ms],
                |row| row.get(0),
            )
            .unwrap_or(false)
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

#[cfg(test)]
#[path = "mcp_capabilities_tests.rs"]
mod tests;
