use super::subagent_tasks::conversation_subagent_tasks_from_connection;
use super::*;

impl Store {
    /// The conversation a thread reopens to, if it has one.
    pub fn thread_last_active_conversation(
        &self,
        user_id: &str,
        thread_id: &str,
    ) -> Result<Option<ConversationBinding>, LedgerError> {
        let guard = self.lock_connection().map_err(LedgerError::Database)?;
        thread_last_active_binding_from_connection(&guard, user_id, thread_id)
    }

    /// Read the persisted restore pointer and its initial ledger page while
    /// holding one connection guard. A renderer therefore paints the exact
    /// conversation the thread selected without first guessing from timestamps.
    pub fn thread_last_active_restore(
        &self,
        user_id: &str,
        thread_id: &str,
        limit: i64,
    ) -> Result<Option<ThreadConversationRestore>, LedgerError> {
        let guard = self.lock_connection().map_err(LedgerError::Database)?;
        let Some(binding) = thread_last_active_binding_from_connection(&guard, user_id, thread_id)?
        else {
            return Ok(None);
        };
        let items =
            conversation_timeline_tail_from_connection(&guard, user_id, &binding.id, limit)?;
        let turns = match (items.first(), items.last()) {
            (Some(first), Some(last)) => conversation_turns_for_window_from_connection(
                &guard,
                user_id,
                &binding.id,
                first.sequence,
                last.sequence,
            )?,
            _ => Vec::new(),
        };
        let tasks = conversation_subagent_tasks_from_connection(&guard, user_id, &binding.id)?;
        Ok(Some(ThreadConversationRestore {
            binding,
            items,
            turns,
            tasks,
            read_only: false,
        }))
    }

    /// Open one saved conversation: claim its worktree's durable restore
    /// pointer and return the page needed to paint it.
    ///
    /// Selection and painting are one operation on purpose. A renderer that
    /// opened a tab and separately asked for history could paint a conversation
    /// the durable pointer never selected, so a restart would return the person
    /// to a different conversation than the one they were reading.
    ///
    /// The pointer moves only if the snapshot was assembled. Selection is the
    /// last statement in the transaction, so a failed or partial hydration
    /// returns an error with durable selection untouched, and the person's
    /// next restart still returns to the conversation they were last able to
    /// read. The whole operation is one write transaction: the reads are local
    /// and bounded by `limit`, and holding the single writer for them is the
    /// price of never publishing a selection Exec could not paint.
    ///
    /// This deliberately does not touch `conversations.updated_at` or the
    /// thread's `last_active`: reading history is not new activity, and
    /// reordering the list or the thread rail on a mere open would move rows
    /// out from under the person browsing them.
    pub fn open_conversation(
        &self,
        user_id: &str,
        conversation_id: &str,
        limit: i64,
    ) -> Result<ThreadConversationRestore, LedgerError> {
        let mut guard = self.lock_connection().map_err(LedgerError::Database)?;
        let transaction = guard.transaction_with_behavior(TransactionBehavior::Immediate)?;
        // Ownership is resolved from durable state, never from the caller: the
        // renderer supplies only a conversation id.
        let thread_id: Option<String> = transaction
            .query_row(
                &format!(
                    "SELECT conversation.thread_id \
                 FROM conversations AS conversation \
                 JOIN threads AS thread ON thread.id = conversation.thread_id \
                 WHERE conversation.id = ?1 AND conversation.user_id = ?2 \
                   AND conversation.deleted_at IS NULL AND thread.deleted_at IS NULL \
                   AND (thread.kind<>'task' OR {})",
                    crate::store::tasks::VISIBLE_TASK_CONVERSATION_SQL
                ),
                params![conversation_id, user_id],
                |row| row.get(0),
            )
            .optional()?;
        let Some(thread_id) = thread_id else {
            return Err(LedgerError::UnknownConversation);
        };

        // Archived Task history is readable; resume and warm admission use the
        // stricter active-only lookup and still refuse it.
        let (binding, read_only) =
            conversation_history_binding_from_connection(&transaction, user_id, conversation_id)?
                .ok_or(LedgerError::UnknownConversation)?;
        let items =
            conversation_timeline_tail_from_connection(&transaction, user_id, &binding.id, limit)?;
        let turns = match (items.first(), items.last()) {
            (Some(first), Some(last)) => conversation_turns_for_window_from_connection(
                &transaction,
                user_id,
                &binding.id,
                first.sequence,
                last.sequence,
            )?,
            _ => Vec::new(),
        };
        let tasks =
            conversation_subagent_tasks_from_connection(&transaction, user_id, &binding.id)?;

        // Reading archived history must not select it as the thread's restore target.
        if !read_only {
            transaction.execute(
                "UPDATE threads SET last_active_conversation_id = ?1 \
                 WHERE id = ?2 AND user_id = ?3",
                params![conversation_id, thread_id, user_id],
            )?;
        }
        transaction.commit()?;

        Ok(ThreadConversationRestore {
            binding,
            items,
            turns,
            tasks,
            read_only,
        })
    }

    /// Local full-text search over user-visible message text.
    pub fn search_conversation_items(
        &self,
        user_id: &str,
        query: &str,
        limit: i64,
    ) -> Result<Vec<LedgerItem>, LedgerError> {
        let guard = self.lock_connection().map_err(LedgerError::Database)?;
        let mut statement = guard.prepare(
            // The columns of `LedgerItem::COLUMNS`, qualified because the joins below share names.
            "SELECT item.id, item.sequence, item.source, item.kind, item.turn_id, \
                    item.parent_item_id, item.text_content, item.payload_json, \
                    item.content_sha256, item.created_at, item.recovered, \
                    item.post_settlement, item.content_origin \
             FROM conversation_search_fts AS fts \
             JOIN conversation_items AS item ON item.rowid = fts.rowid \
             JOIN conversations AS conversation ON conversation.id = item.conversation_id \
             JOIN threads AS thread ON thread.id = conversation.thread_id \
             JOIN repositories AS repository ON repository.id = thread.repository_id \
             WHERE conversation_search_fts MATCH ?1 \
               AND item.user_id = ?2 \
               AND item.deleted_at IS NULL \
               AND conversation.deleted_at IS NULL \
               AND thread.deleted_at IS NULL \
               AND repository.deleted_at IS NULL \
             ORDER BY rank \
             LIMIT ?3",
        )?;
        let items = statement
            .query_map(params![query, user_id, limit], LedgerItem::from_row)?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(items)
    }
}
