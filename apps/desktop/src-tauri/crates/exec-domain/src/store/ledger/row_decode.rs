use super::*;

pub fn binding_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<ConversationBinding> {
    Ok(ConversationBinding {
        id: row.get(0)?,
        thread_id: row.get(1)?,
        title: row.get(2)?,
        harness_id: row.get(3)?,
        native_session_id: row.get(4)?,
        selected_model_id: row.get(5)?,
        adapter_version: row.get(6)?,
        transcript_protocol: row.get(7)?,
        state: row.get(8)?,
        last_sequence: row.get(9)?,
        created_at: row.get(10)?,
        updated_at: row.get(11)?,
    })
}
