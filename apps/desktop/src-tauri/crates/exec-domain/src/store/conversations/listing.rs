use rusqlite::params;

use super::projection::conversation_list_item_from_row;
use super::types::{
    ConversationCursor, ConversationListPage, AGENT_LABEL_KEY, CONVERSATION_PAGE_LIMIT,
};
use crate::store::ledger::LedgerError;
use crate::store::Store;

impl Store {
    pub fn conversation_list_page(
        &self,
        user_id: &str,
        thread_id: &str,
        cursor: Option<&str>,
        limit: i64,
    ) -> Result<ConversationListPage, LedgerError> {
        let cursor = cursor.map(ConversationCursor::decode).transpose()?;
        let limit = limit.clamp(1, CONVERSATION_PAGE_LIMIT);
        let guard = self.lock_connection().map_err(LedgerError::Database)?;

        let mut statement = guard.prepare(
            "SELECT conversation.id, \
                    conversation.title, \
                    conversation.harness_id, \
                    conversation.selected_model_id, \
                    conversation.state, \
                    conversation.binding_state, \
                    conversation.updated_at, \
                    agent_label.display_name, \
                    model_label.display_name, \
                    EXISTS( \
                      SELECT 1 FROM conversation_turns AS turn \
                      WHERE turn.conversation_id = conversation.id \
                        AND turn.terminal_state IS NULL \
                    ), \
                    thread.last_active_conversation_id IS NOT NULL \
                      AND thread.last_active_conversation_id = conversation.id \
             FROM conversations AS conversation \
             JOIN threads AS thread ON thread.id = conversation.thread_id \
             JOIN repositories AS repository ON repository.id = thread.repository_id \
             LEFT JOIN harness_display_labels AS agent_label \
               ON agent_label.user_id = ?2 \
              AND agent_label.harness_id = conversation.harness_id \
              AND agent_label.model_id = ?3 \
             LEFT JOIN harness_display_labels AS model_label \
               ON model_label.user_id = ?2 \
              AND model_label.harness_id = conversation.harness_id \
              AND conversation.selected_model_id IS NOT NULL \
              AND conversation.selected_model_id <> ?3 \
              AND model_label.model_id = conversation.selected_model_id \
             WHERE conversation.thread_id = ?1 \
               AND conversation.user_id = ?2 \
               AND conversation.deleted_at IS NULL \
               AND thread.user_id = ?2 \
               AND thread.deleted_at IS NULL \
               AND thread.state = 'active' \
               AND ( \
                 ?4 IS NULL \
                 OR conversation.updated_at < ?4 \
                 OR (conversation.updated_at = ?4 AND conversation.id < ?5) \
               ) \
             ORDER BY conversation.updated_at DESC, conversation.id DESC \
             LIMIT ?6",
        )?;

        // One extra row answers "is there another page" without a second query
        // and without claiming a next page that does not exist.
        let mut items = statement
            .query_map(
                params![
                    thread_id,
                    user_id,
                    AGENT_LABEL_KEY,
                    cursor.as_ref().map(|cursor| cursor.updated_at),
                    cursor
                        .as_ref()
                        .map(|cursor| cursor.conversation_id.as_str()),
                    limit + 1,
                ],
                conversation_list_item_from_row,
            )?
            .collect::<Result<Vec<_>, _>>()?;

        let next_cursor = if items.len() as i64 > limit {
            items.truncate(limit as usize);
            items.last().map(|item| {
                ConversationCursor {
                    updated_at: item.updated_at,
                    conversation_id: item.conversation_id.clone(),
                }
                .encode()
            })
        } else {
            None
        };

        Ok(ConversationListPage { items, next_cursor })
    }
}
