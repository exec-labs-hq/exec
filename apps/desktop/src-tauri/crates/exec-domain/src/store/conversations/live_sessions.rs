use rusqlite::{params, OptionalExtension};

use super::projection::conversation_list_item_from_row;
use super::types::{ConversationListItem, AGENT_LABEL_KEY};
use crate::store::ledger::LedgerError;
use crate::store::Store;

impl Store {
    pub fn conversation_list_items_for_sessions(
        &self,
        user_id: &str,
        thread_id: &str,
        session_ids: &[String],
    ) -> Result<Vec<ConversationListItem>, LedgerError> {
        if session_ids.is_empty() {
            return Ok(Vec::new());
        }
        let guard = self.lock_connection().map_err(LedgerError::Database)?;
        let mut statement = guard.prepare(&format!(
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
               AND conversation.id = ?4 \
               AND conversation.deleted_at IS NULL \
               AND conversation.archived_at IS NULL \
               AND conversation.binding_state = 'active' \
               AND conversation.state NOT IN ('failed', 'closed') \
               AND thread.user_id = ?2 \
               AND thread.deleted_at IS NULL \
               AND thread.state = 'active' \
               AND (thread.kind<>'task' OR {})",
            crate::store::tasks::VISIBLE_TASK_CONVERSATION_SQL,
        ))?;
        let mut items = Vec::with_capacity(session_ids.len());
        for session_id in session_ids {
            let item = statement
                .query_row(
                    params![thread_id, user_id, AGENT_LABEL_KEY, session_id],
                    conversation_list_item_from_row,
                )
                .optional()?;
            if let Some(item) = item {
                items.push(item);
            }
        }
        Ok(items)
    }
}
