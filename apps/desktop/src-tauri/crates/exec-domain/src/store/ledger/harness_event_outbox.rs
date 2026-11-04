//! Durable memory-ingest and completion signals derived from managed harness events.

use super::*;
use crate::store::memory_outbox::MEMORY_OUTBOX_COMPLETION_HINT;

#[allow(clippy::too_many_arguments)]
pub(crate) fn enqueue_harness_event_outbox(
    transaction: &Transaction<'_>,
    envelope: &HarnessEventEnvelope,
    kind: ItemKind,
    text_content: Option<&str>,
    sequence: i64,
    harness_id: &str,
    native_session_id: Option<&str>,
    project_id: Option<&str>,
    conversation_id: &str,
    now: i64,
) -> Result<(), LedgerError> {
    // Personal chats feed memory only through `personal_memory_intake`; this
    // legacy path would queue tool, error and worker events from them.
    if super::personal_memory_intake::in_personal_thread(transaction, conversation_id) {
        return Ok(());
    }
    if should_ingest(kind, &envelope.event) {
        enqueue_raw_event(
            transaction,
            envelope,
            kind,
            text_content,
            sequence,
            harness_id,
            native_session_id.unwrap_or(conversation_id),
            project_id,
            now,
        )?;
    }
    if is_terminal_turn(&envelope.event) {
        if let (Some(native_session_id), Some(project_id)) = (
            native_session_id.filter(|id| !id.is_empty()),
            project_id.filter(|id| !id.is_empty()),
        ) {
            enqueue_completion_hint(
                transaction,
                envelope,
                harness_id,
                native_session_id,
                project_id,
                now,
            )?;
        }
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn enqueue_raw_event(
    transaction: &Transaction<'_>,
    envelope: &HarnessEventEnvelope,
    kind: ItemKind,
    text_content: Option<&str>,
    sequence: i64,
    harness_id: &str,
    native_session_id: &str,
    project_id: Option<&str>,
    now: i64,
) -> Result<(), LedgerError> {
    let event_kind = event_kind(kind);
    let payload = serde_json::json!({
        "logical_key": envelope.event_id,
        "sequence": sequence,
        "occurred_at": now,
        "event_kind": event_kind,
        "role": match kind {
            ItemKind::AssistantMessage => Some("assistant"),
            ItemKind::UserMessage => Some("user"),
            ItemKind::Activity => Some("tool"),
            _ => None,
        },
        "tool_name": None::<String>,
        "visible_content": text_content,
        "result_summary": None::<String>,
        "outcome": match &envelope.event {
            HarnessEvent::SessionErrorEvent(_) => Some("failure".to_string()),
            HarnessEvent::TurnEvent(turn) => Some(format!("{:?}", turn.status).to_lowercase()),
            _ => Some("success".to_string()),
        },
        "metadata_json": None::<String>,
    });
    transaction.execute(
        "INSERT OR IGNORE INTO memory_ingest_outbox \
         (id, harness_id, native_session_id, project_id, event_kind, payload_json, enqueued_at, status) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'pending')",
        params![
            format!("outbox:{}", envelope.event_id),
            harness_id,
            native_session_id,
            project_id,
            event_kind,
            payload.to_string(),
            now,
        ],
    )?;
    Ok(())
}

fn enqueue_completion_hint(
    transaction: &Transaction<'_>,
    envelope: &HarnessEventEnvelope,
    harness_id: &str,
    native_session_id: &str,
    project_id: &str,
    now: i64,
) -> Result<(), LedgerError> {
    transaction.execute(
        "INSERT OR IGNORE INTO memory_ingest_outbox \
         (id, harness_id, native_session_id, project_id, event_kind, payload_json, enqueued_at, status) \
         VALUES (?1, ?2, ?3, ?4, ?5, '{}', ?6, 'pending')",
        params![
            format!("outbox:completion:{}", envelope.event_id),
            harness_id,
            native_session_id,
            project_id,
            MEMORY_OUTBOX_COMPLETION_HINT,
            now,
        ],
    )?;
    Ok(())
}

fn should_ingest(kind: ItemKind, event: &HarnessEvent) -> bool {
    matches!(
        kind,
        ItemKind::AssistantMessage | ItemKind::Error | ItemKind::Activity | ItemKind::UserMessage
    ) || matches!(event, HarnessEvent::TurnEvent(_))
}

fn is_terminal_turn(event: &HarnessEvent) -> bool {
    matches!(
        event,
        HarnessEvent::TurnEvent(turn)
            if matches!(
                turn.status,
                TurnEventStatus::Completed
                    | TurnEventStatus::Interrupted
                    | TurnEventStatus::Failed
                    | TurnEventStatus::Cancelled
            )
    )
}

fn event_kind(kind: ItemKind) -> &'static str {
    match kind {
        ItemKind::AssistantMessage => "message",
        ItemKind::UserMessage => "user_prompt",
        ItemKind::Activity => "tool_result",
        ItemKind::Error => "error",
        _ => "turn",
    }
}
