//! Retirement for the exact conversation capability issued to a prepared launch.

use rusqlite::params;

use super::{db_error, digest, Store};

impl Store {
    /// Revoke the exact prepared launch grant without touching a replacement.
    pub fn revoke_conversation_capability_if_token(
        &self,
        conversation_id: &str,
        token: &str,
        now_ms: i64,
    ) -> Result<(), String> {
        self.lock_connection()?
            .execute(
                "UPDATE mcp_conversation_capabilities SET revoked_at_ms=COALESCE(revoked_at_ms,?3)
                 WHERE conversation_id=?1 AND token_sha256=?2",
                params![conversation_id, digest(token), now_ms],
            )
            .map_err(db_error)?;
        Ok(())
    }
}
