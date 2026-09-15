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

pub fn thread_last_active_binding_from_connection(
    connection: &Connection,
    user_id: &str,
    thread_id: &str,
) -> Result<Option<ConversationBinding>, LedgerError> {
    let binding = connection
        .query_row(
            "SELECT c.id, c.thread_id, c.title, c.harness_id, c.native_session_id, \
                    c.selected_model_id, c.adapter_version, c.transcript_protocol, \
                    c.state, c.last_sequence, \
                    c.created_at, c.updated_at \
             FROM threads AS t \
             JOIN conversations AS c ON c.id = t.last_active_conversation_id \
             WHERE t.id = ?1 AND t.user_id = ?2 AND c.deleted_at IS NULL \
               AND c.archived_at IS NULL",
            params![thread_id, user_id],
            binding_from_row,
        )
        .optional()?;
    Ok(binding)
}
