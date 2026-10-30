//! Conversation browsing: metadata-only projections, stable cursors, durable
//! display labels, and deterministic titles.
//!
//! This module is deliberately separate from the transcript ledger. Browsing
//! saved conversations must never read transcript items, turns, tool bodies, or
//! artifacts: it answers "what conversations exist in this worktree" from one
//! bounded query, and the timeline is loaded only when a conversation is opened.

mod agent_sessions;
mod labels;
mod listing;
mod live_sessions;
mod projection;
mod titles;
mod types;
mod usage;

#[cfg(test)]
mod tests;

pub use projection::conversation_activity;
pub use titles::{
    derive_conversation_title, derive_title_from_text_file, heal_attached_placeholder_titles,
};
#[allow(unused_imports)]
pub use types::{
    AgentSessionConversationRow, ConversationListActivity, ConversationListItem,
    ConversationListPage, HarnessDisplayLabel, CONVERSATION_PAGE_LIMIT,
};
