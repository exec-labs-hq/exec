use super::*;

pub fn conversation_binding_from_connection(
    connection: &Connection,
    user_id: &str,
    conversation_id: &str,
) -> Result<Option<ConversationBinding>, LedgerError> {
    let binding = connection
        .query_row(
            "SELECT id, thread_id, title, harness_id, native_session_id, \
                    selected_model_id, adapter_version, transcript_protocol, \
                    state, last_sequence, \
                    created_at, updated_at \
             FROM conversations \
             WHERE id = ?1 AND user_id = ?2 AND deleted_at IS NULL AND archived_at IS NULL",
            params![conversation_id, user_id],
            binding_from_row,
        )
        .optional()?;
    Ok(binding)
}

/// History admission only: unlike the resume path above, an archived row is
/// returned, flagged read-only, but only for an owned, visible Task conversation.
/// Archived project conversations and hidden worker children stay refused.
pub(super) fn conversation_history_binding_from_connection(
    connection: &Connection,
    user_id: &str,
    conversation_id: &str,
) -> Result<Option<(ConversationBinding, bool)>, LedgerError> {
    let binding = connection
        .query_row(
            &format!(
                "SELECT conversation.id, conversation.thread_id, conversation.title, \
                        conversation.harness_id, conversation.native_session_id, \
                        conversation.selected_model_id, conversation.adapter_version, \
                        conversation.transcript_protocol, conversation.state, \
                        conversation.last_sequence, conversation.created_at, \
                        conversation.updated_at, conversation.archived_at IS NOT NULL \
                 FROM conversations AS conversation \
                 JOIN threads AS thread ON thread.id = conversation.thread_id \
                 WHERE conversation.id = ?1 AND conversation.user_id = ?2 \
                   AND conversation.deleted_at IS NULL \
                   AND (conversation.archived_at IS NULL \
                     OR (thread.kind = 'task' AND thread.deleted_at IS NULL AND {}))",
                crate::store::tasks::VISIBLE_TASK_CONVERSATION_SQL
            ),
            params![conversation_id, user_id],
            |row| Ok((binding_from_row(row)?, row.get::<_, bool>(12)?)),
        )
        .optional()?;
    Ok(binding)
}

pub fn thread_last_active_binding_from_connection(
    connection: &Connection,
    user_id: &str,
    thread_id: &str,
) -> Result<Option<ConversationBinding>, LedgerError> {
    // Task child activity can advance the thread pointer. Restore only a
    // visible Task, retaining an explicit visible selection when one exists.
    let binding = connection.query_row(
        &format!("SELECT conversation.id,conversation.thread_id,conversation.title,conversation.harness_id,
            conversation.native_session_id,conversation.selected_model_id,conversation.adapter_version,
            conversation.transcript_protocol,conversation.state,conversation.last_sequence,
            conversation.created_at,conversation.updated_at
         FROM threads AS thread
         JOIN conversations AS conversation ON conversation.thread_id=thread.id AND conversation.user_id=thread.user_id
         WHERE thread.id=?1 AND thread.user_id=?2
           AND conversation.deleted_at IS NULL AND conversation.archived_at IS NULL
           AND ((thread.kind<>'task' AND conversation.id=thread.last_active_conversation_id)
             OR (thread.kind='task' AND thread.last_active_conversation_id IS NOT NULL
               AND thread.deleted_at IS NULL AND thread.state='active' AND {}))
         ORDER BY (conversation.id=thread.last_active_conversation_id) DESC,
           conversation.updated_at DESC,conversation.id DESC LIMIT 1",
            crate::store::tasks::VISIBLE_TASK_CONVERSATION_SQL),
        params![thread_id,user_id],binding_from_row,
    ).optional()?;
    Ok(binding)
}
