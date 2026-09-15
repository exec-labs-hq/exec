use rusqlite::Row;

use super::types::{ConversationListActivity, ConversationListItem};

pub fn conversation_list_item_from_row(row: &Row<'_>) -> rusqlite::Result<ConversationListItem> {
    let agent_id: String = row.get(2)?;
    let model_id: Option<String> = row.get(3)?;
    let state: String = row.get(4)?;
    let binding_state: String = row.get(5)?;
    let has_open_turn: bool = row.get::<_, i64>(9)? == 1;
    Ok(ConversationListItem {
        conversation_id: row.get(0)?,
        title: row.get(1)?,
        agent_display_name: row.get(7)?,
        agent_id: (!agent_id.is_empty()).then_some(agent_id),
        model_display_name: row.get(8)?,
        model_id: model_id.filter(|model_id| !model_id.is_empty()),
        activity: conversation_activity(&state, &binding_state, has_open_turn),
        updated_at: row.get(6)?,
        is_active: row.get::<_, i64>(10)? == 1,
    })
}

pub fn conversation_activity(
    state: &str,
    binding_state: &str,
    has_open_turn: bool,
) -> ConversationListActivity {
    if binding_state == "quarantined" || state == "failed" {
        return ConversationListActivity::NeedsAttention;
    }
    if state == "creating" {
        return ConversationListActivity::Preparing;
    }
    if has_open_turn && state == "waiting" {
        return ConversationListActivity::NeedsAttention;
    }
    if has_open_turn && state == "working" {
        return ConversationListActivity::Working;
    }
    ConversationListActivity::Idle
}
