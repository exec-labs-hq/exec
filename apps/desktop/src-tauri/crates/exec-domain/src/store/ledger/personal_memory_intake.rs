//! Canonical personal-chat text handed to memory ingest.
//!
//! Only two things leave a personal root chat for memory: a message the person
//! authored (`HumanProvided` user message) and a completed assistant text block
//! from the root itself. Worker conversations, relayed reports, briefs, tool
//! activity and reasoning never enter. Every function here is best effort: a
//! failed enqueue is dropped so it can never roll back the chat write.

use super::*;
use crate::harness_host::protocol::ItemUpsertEventNormalizedStatus;

/// The one assistant block kind that carries answer text. Anything else in an
/// `assistant.message` (references, tool output) is not conversation text.
const ASSISTANT_TEXT_BLOCK: &str = "assistant.text";

/// Queue a human message from a personal root chat, read back from the stored
/// row so the decision rests on its recorded origin. Calling it again for an
/// item already queued is a no-op, which is what lets a replayed send recover
/// an enqueue that failed the first time.
pub(super) fn enqueue_human_item(
    transaction: &Transaction<'_>,
    user_id: &str,
    conversation_id: &str,
    item_id: &str,
) {
    let stored = transaction
        .query_row(
            "SELECT text_content,sequence,created_at FROM conversation_items \
             WHERE id=?1 AND conversation_id=?2 AND user_id=?3 AND source='user' \
               AND kind='user_message' AND content_origin='human_provided' \
               AND parent_item_id IS NULL AND deleted_at IS NULL",
            params![item_id, conversation_id, user_id],
            |row| {
                Ok((
                    row.get::<_, Option<String>>(0)?,
                    row.get::<_, i64>(1)?,
                    row.get::<_, i64>(2)?,
                ))
            },
        )
        .optional();
    let Ok(Some((Some(text), sequence, created_at))) = stored else {
        return;
    };
    if text.trim().is_empty() {
        return;
    }
    enqueue(
        transaction,
        Intake {
            user_id,
            conversation_id,
            item_id,
            sequence,
            now: created_at,
            event_kind: "user_prompt",
            role: "user",
            text: &text,
        },
    );
}

/// Queue a completed assistant message from a personal root chat.
pub(super) fn enqueue_assistant_message(
    transaction: &Transaction<'_>,
    user_id: &str,
    conversation_id: &str,
    event: &ItemUpsertEvent,
    result: &UpsertResult,
    now: i64,
) {
    let (UpsertResult::Inserted { item_id, sequence }
    | UpsertResult::Updated { item_id, sequence }
    | UpsertResult::Duplicate { item_id, sequence }) = result
    else {
        return;
    };
    if event.semantic_type != "assistant.message"
        || !matches!(
            event.normalized_status,
            ItemUpsertEventNormalizedStatus::Succeeded
        )
    {
        return;
    }
    let mut blocks: Vec<_> = event
        .blocks
        .iter()
        .filter(|block| block.complete && block.semantic_type == ASSISTANT_TEXT_BLOCK)
        .collect();
    blocks.sort_by_key(|block| block.ordinal);
    let text: String = blocks
        .iter()
        .filter_map(|block| match &block.storage {
            HarnessContentBlockStorageV1::InlineText { text } => Some(text.as_str()),
            _ => None,
        })
        .collect();
    if text.trim().is_empty() || !is_model_answer_to_a_human(transaction, conversation_id, item_id)
    {
        return;
    }
    enqueue(
        transaction,
        Intake {
            user_id,
            conversation_id,
            item_id,
            sequence: *sequence,
            now,
            event_kind: "message",
            role: "assistant",
            text: &text,
        },
    );
}

struct Intake<'a> {
    user_id: &'a str,
    conversation_id: &'a str,
    item_id: &'a str,
    sequence: i64,
    now: i64,
    event_kind: &'static str,
    role: &'static str,
    text: &'a str,
}

fn enqueue(transaction: &Transaction<'_>, intake: Intake<'_>) {
    let Some(harness_id) =
        personal_root_harness(transaction, intake.user_id, intake.conversation_id)
    else {
        return;
    };
    let payload = serde_json::json!({
        "logical_key": format!("personal:{}:{}", intake.role, intake.item_id),
        "sequence": intake.sequence,
        "occurred_at": intake.now,
        "event_kind": intake.event_kind,
        "role": intake.role,
        "tool_name": None::<String>,
        "visible_content": intake.text,
        "result_summary": None::<String>,
        "outcome": "success",
        "metadata_json": None::<String>,
    });
    // The conversation id keys the trajectory so both roles land in one chat.
    // No project: a personal chat has no repository to scope to.
    let _ = transaction.execute(
        "INSERT OR IGNORE INTO memory_ingest_outbox \
         (id, harness_id, native_session_id, project_id, event_kind, payload_json, enqueued_at, status) \
         VALUES (?1, ?2, ?3, NULL, ?4, ?5, ?6, 'pending')",
        params![
            format!("outbox:personal:{}:{}", intake.role, intake.item_id),
            harness_id,
            intake.conversation_id,
            intake.event_kind,
            payload.to_string(),
            intake.now,
        ],
    );
}

/// A personal root is the person's own chat: purpose `personal`, in a task
/// thread with no repository or loop, and never a delegated worker's conversation. The root's own coordinator
/// attempt (no parent worker) links to the chat and does not exclude it.
fn personal_root_harness(
    transaction: &Transaction<'_>,
    user_id: &str,
    conversation_id: &str,
) -> Option<String> {
    transaction
        .query_row(
            "SELECT chat.harness_id FROM conversations AS chat \
             JOIN threads AS thread ON thread.id=chat.thread_id \
             WHERE chat.id=?1 AND chat.user_id=?2 AND chat.purpose='personal' \
               AND chat.deleted_at IS NULL AND thread.user_id=?2 AND thread.kind='task' \
               AND thread.repository_id IS NULL AND thread.loop_id IS NULL \
               AND NOT EXISTS (SELECT 1 FROM orchestration_worker_attempts AS attempt \
                               JOIN orchestration_workers AS worker ON worker.id=attempt.worker_id \
                               WHERE attempt.child_conversation_id=chat.id \
                                 AND worker.parent_worker_id IS NOT NULL)",
            params![conversation_id, user_id],
            |row| row.get(0),
        )
        .optional()
        .ok()
        .flatten()
}

/// A genuine model answer: stored as harness output, in a turn a person started.
/// A reply to a relayed worker report or other generated prompt is the same
/// experience the report already describes, so it is not queued again.
fn is_model_answer_to_a_human(
    transaction: &Transaction<'_>,
    conversation_id: &str,
    item_id: &str,
) -> bool {
    transaction
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM conversation_items AS item \
               JOIN conversation_turns AS turn ON turn.id=item.turn_id \
               JOIN conversation_items AS prompt ON prompt.id=turn.user_item_id \
             WHERE item.id=?1 AND item.conversation_id=?2 AND item.source='harness' \
               AND item.kind='assistant_message' AND item.content_origin='harness_generated' \
               AND item.deleted_at IS NULL AND prompt.source='user' \
               AND prompt.kind='user_message' AND prompt.content_origin='human_provided')",
            params![item_id, conversation_id],
            |row| row.get(0),
        )
        .unwrap_or(false)
}

/// True for a personal chat's thread: its root and every hidden worker in it.
/// Fails closed, so an unreadable answer is treated as personal.
pub(super) fn in_personal_thread(transaction: &Transaction<'_>, conversation_id: &str) -> bool {
    transaction
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM conversations AS chat \
               JOIN conversations AS member ON member.thread_id=chat.thread_id \
             WHERE member.id=?1 AND chat.purpose='personal')",
            [conversation_id],
            |row| row.get(0),
        )
        .unwrap_or(true)
}
