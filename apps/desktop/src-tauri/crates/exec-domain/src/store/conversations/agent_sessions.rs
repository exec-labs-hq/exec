use rusqlite::params;

use super::types::AgentSessionConversationRow;
use crate::store::ledger::LedgerError;
use crate::store::Store;

impl Store {
    pub fn agent_session_conversations(
        &self,
        user_id: &str,
        repository_id: &str,
        limit: i64,
    ) -> Result<(Vec<AgentSessionConversationRow>, bool), LedgerError> {
        let guard = self.lock_connection().map_err(LedgerError::Database)?;
        let mut statement = guard.prepare(
            "SELECT conversation.id, \
                    conversation.thread_id, \
                    conversation.title, \
                    conversation.harness_id, \
                    conversation.native_session_id, \
                    conversation.updated_at \
             FROM conversations AS conversation \
             JOIN threads AS thread ON thread.id = conversation.thread_id \
             JOIN repositories AS repository ON repository.id = thread.repository_id \
             WHERE conversation.user_id = ?1 \
               AND conversation.deleted_at IS NULL \
               AND conversation.archived_at IS NULL \
               AND EXISTS( \
                 SELECT 1 FROM conversation_items AS item \
                 WHERE item.conversation_id = conversation.id \
                   AND item.deleted_at IS NULL) \
               AND thread.user_id = ?1 \
               AND thread.repository_id = ?2 \
               AND thread.kind = 'repository' \
               AND thread.deleted_at IS NULL \
               AND thread.state = 'active' \
               AND repository.user_id = ?1 \
               AND repository.deleted_at IS NULL \
             ORDER BY conversation.updated_at DESC, conversation.id DESC \
             LIMIT ?3",
        )?;
        let limit = limit.clamp(1, 5_000);
        let mut rows = statement
            .query_map(params![user_id, repository_id, limit + 1], |row| {
                Ok(AgentSessionConversationRow {
                    conversation_id: row.get(0)?,
                    thread_id: row.get(1)?,
                    title: row.get(2)?,
                    harness_id: row.get(3)?,
                    native_session_id: row.get(4)?,
                    updated_at: row.get(5)?,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        let truncated = rows.len() as i64 > limit;
        rows.truncate(limit as usize);
        Ok((rows, truncated))
    }

    /// Every durable conversation across the user's active repository
    /// worktrees, newest first.
    ///
    /// This is the All Projects companion to
    /// [`Self::agent_session_conversations`]. Tombstoned repositories and
    /// their conversations stay absent: observing external local history must
    /// never resurrect durable Exec state that the person deleted.
    pub fn all_agent_session_conversations(
        &self,
        user_id: &str,
        limit: i64,
    ) -> Result<(Vec<AgentSessionConversationRow>, bool), LedgerError> {
        let guard = self.lock_connection().map_err(LedgerError::Database)?;
        let mut statement = guard.prepare(
            "SELECT conversation.id, \
                    conversation.thread_id, \
                    conversation.title, \
                    conversation.harness_id, \
                    conversation.native_session_id, \
                    conversation.updated_at \
             FROM conversations AS conversation \
             JOIN threads AS thread ON thread.id = conversation.thread_id \
             JOIN repositories AS repository ON repository.id = thread.repository_id \
             WHERE conversation.user_id = ?1 \
               AND conversation.deleted_at IS NULL \
               AND conversation.archived_at IS NULL \
               AND EXISTS( \
                 SELECT 1 FROM conversation_items AS item \
                 WHERE item.conversation_id = conversation.id \
                   AND item.deleted_at IS NULL) \
               AND thread.user_id = ?1 \
               AND thread.kind = 'repository' \
               AND thread.deleted_at IS NULL \
               AND thread.state = 'active' \
               AND repository.user_id = ?1 \
               AND repository.deleted_at IS NULL \
             ORDER BY conversation.updated_at DESC, conversation.id DESC \
             LIMIT ?2",
        )?;
        let limit = limit.clamp(1, 5_000);
        let mut rows = statement
            .query_map(params![user_id, limit + 1], |row| {
                Ok(AgentSessionConversationRow {
                    conversation_id: row.get(0)?,
                    thread_id: row.get(1)?,
                    title: row.get(2)?,
                    harness_id: row.get(3)?,
                    native_session_id: row.get(4)?,
                    updated_at: row.get(5)?,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        let truncated = rows.len() as i64 > limit;
        rows.truncate(limit as usize);
        Ok((rows, truncated))
    }
}
