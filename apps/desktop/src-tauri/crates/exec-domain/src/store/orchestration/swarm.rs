//! A chat's Swarm switch: whether the agent in it may start other agents.
//!
//! The switch is a fact about the chat the person is typing in, so it is read and written by the
//! chat's id and always scoped to its owner. It is read again on every delegation, never cached in
//! a token, which is why flipping it takes effect on the very next call.

use rusqlite::{params, OptionalExtension};

use crate::store::{db_error, Store};

impl Store {
    /// Whether the chat has switched Swarm on. A chat that is not the person's reads as off.
    pub fn conversation_swarm_enabled(
        &self,
        user_id: &str,
        conversation_id: &str,
    ) -> Result<bool, String> {
        Ok(self
            .lock_connection()?
            .query_row(
                "SELECT swarm_enabled FROM conversations
                  WHERE id = ?1 AND user_id = ?2 AND deleted_at IS NULL",
                params![conversation_id, user_id],
                |row| row.get::<_, i64>(0),
            )
            .optional()
            .map_err(db_error)?
            .is_some_and(|value| value != 0))
    }

    /// Switch Swarm on or off for the chat. Returns false when it is not one of the person's chats.
    /// The chat's `updated_at` is left alone: this is a setting, not activity, and must not reorder
    /// the sidebar.
    pub fn set_conversation_swarm_enabled(
        &self,
        user_id: &str,
        conversation_id: &str,
        enabled: bool,
    ) -> Result<bool, String> {
        let changed = self
            .lock_connection()?
            .execute(
                "UPDATE conversations SET swarm_enabled = ?3
                  WHERE id = ?1 AND user_id = ?2 AND deleted_at IS NULL",
                params![conversation_id, user_id, i64::from(enabled)],
            )
            .map_err(db_error)?;
        Ok(changed > 0)
    }
}

#[cfg(test)]
#[path = "swarm_tests.rs"]
mod tests;
