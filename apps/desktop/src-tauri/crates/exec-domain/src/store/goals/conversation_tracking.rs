use std::path::Path;

use rusqlite::{params, OptionalExtension, TransactionBehavior};
use serde::Serialize;

use super::super::{db_error, Store};
use super::{ensure_chat_goal, GoalRecord};
use crate::exec::goal::identity::write_goal_identity;
use crate::exec::goal::{write_brief, GoalBrief};

struct ConversationTrackingInput {
    repository_id: String,
    worktree_path: String,
    objective: String,
}

/// The one-time result of promoting a conversation into a durable Goal.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackedConversationGoal {
    pub goal: GoalRecord,
    pub created: bool,
}

impl Store {
    /// Persist an existing repository conversation as a Goal without starting
    /// a Run. The Goal brief is written before SQLite commits, so a successful
    /// response never points the board at a missing durable definition.
    pub fn track_conversation_goal(
        &self,
        user_id: &str,
        conversation_id: &str,
        now_ms: i64,
    ) -> Result<TrackedConversationGoal, String> {
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let input = tracking_input(&transaction, user_id, conversation_id)?
            .ok_or_else(|| "Conversation is unavailable.".to_string())?;
        let objective = input.objective.trim();
        if objective.is_empty() {
            return Err("Conversation is unavailable.".to_string());
        }
        let tracked = ensure_chat_goal(
            &transaction,
            user_id,
            &input.repository_id,
            conversation_id,
            objective,
            now_ms,
        )?;
        if tracked.created {
            write_goal_identity(
                Path::new(&input.worktree_path),
                tracked.slug.as_str(),
                &tracked.key,
            )
            .map_err(|_| "Goal artifacts are unavailable.".to_string())?;
            write_brief(
                Path::new(&input.worktree_path),
                tracked.slug.as_str(),
                &GoalBrief {
                    title: tracked.title,
                    objective: objective.to_string(),
                },
            )
            .map_err(|_| "Goal artifacts are unavailable.".to_string())?;
        }
        transaction.commit().map_err(db_error)?;
        drop(connection);
        let goal = self
            .goal(user_id, &tracked.id)?
            .ok_or_else(|| "Goal was not persisted.".to_string())?;
        Ok(TrackedConversationGoal {
            goal,
            created: tracked.created,
        })
    }
}

fn tracking_input(
    transaction: &rusqlite::Transaction<'_>,
    user_id: &str,
    conversation_id: &str,
) -> Result<Option<ConversationTrackingInput>, String> {
    transaction
        .query_row(
            "SELECT thread.repository_id,thread.worktree_path,item.text_content
             FROM conversations AS conversation
             JOIN threads AS thread
               ON thread.id=conversation.thread_id AND thread.user_id=conversation.user_id
             JOIN repositories AS repository
               ON repository.id=thread.repository_id AND repository.user_id=thread.user_id
              AND repository.deleted_at IS NULL
             JOIN conversation_items AS item
               ON item.conversation_id=conversation.id
              AND item.source='user' AND item.kind='user_message'
              AND item.deleted_at IS NULL
              AND length(trim(item.text_content)) > 0
             WHERE conversation.id=?1 AND conversation.user_id=?2
               AND conversation.deleted_at IS NULL AND thread.kind='repository'
               AND thread.state='active' AND thread.deleted_at IS NULL
             ORDER BY item.sequence ASC LIMIT 1",
            params![conversation_id, user_id],
            |row| {
                Ok(ConversationTrackingInput {
                    repository_id: row.get(0)?,
                    worktree_path: row.get(1)?,
                    objective: row.get(2)?,
                })
            },
        )
        .optional()
        .map_err(db_error)
}

#[cfg(test)]
#[path = "conversation_tracking_tests.rs"]
mod tests;
