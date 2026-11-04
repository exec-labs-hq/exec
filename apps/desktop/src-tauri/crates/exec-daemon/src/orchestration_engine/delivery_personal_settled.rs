//! A delivered explicit success already told its personal parent what completed.
use super::{claim, complete, MessageRow, Rec, Store};
use exec_domain::orchestration::message::{
    Authority, MessageKind, Relation, SenderKind, SystemEvent,
};

const COVERED_SQL: &str = "SELECT EXISTS(
 SELECT 1 FROM orchestration_workers AS root
 JOIN runs AS run ON run.id=root.run_id
 JOIN conversations AS chat ON chat.id=run.parent_conversation_id AND chat.user_id=run.user_id
 JOIN threads AS thread ON thread.id=chat.thread_id AND thread.user_id=chat.user_id
 JOIN orchestration_workers AS child ON child.run_id=run.id AND child.parent_worker_id=root.id
 JOIN orchestration_worker_attempts AS attempt ON attempt.worker_id=child.id
 WHERE root.id=?1 AND root.current_generation=?2 AND root.parent_worker_id IS NULL
   AND root.role='orchestrator' AND chat.id=?3 AND chat.thread_id=run.thread_id
   AND chat.purpose='personal' AND thread.kind='task' AND thread.loop_id IS NULL
   AND thread.repository_id IS NULL AND thread.branch='' AND run.repository_id IS NULL
   AND run.id=?4 AND child.id=?5 AND attempt.state='succeeded'
   AND ?6='settled:'||child.id||':'||attempt.generation
   AND EXISTS(SELECT 1 FROM orchestration_messages AS result
     WHERE result.run_id=run.id AND result.to_worker_id=root.id
       AND result.from_kind='agent' AND result.from_worker_id=child.id
       AND result.from_generation=attempt.generation AND result.kind='result'
       AND result.result_source='reported' AND result.outcome='ok'
       AND result.delivered_at_ms IS NOT NULL))";

/// Inspect only the pump's existing bounded page. Receipts retain history and
/// never advance the inbox cursor or consume an autonomous wake attempt.
pub(super) fn receipt(
    store: &Store,
    recipient: &Rec,
    rows: &mut Vec<(MessageRow, Option<i64>)>,
    now: i64,
) -> Result<u32, String> {
    let mut completed = 0;
    let mut pending = Vec::with_capacity(rows.len());
    for (message, started) in rows.drain(..) {
        if started.is_none() && covered(store, recipient, &message)? {
            let token = format!("claim-{}-{now}", message.message_id);
            if claim(store, &message.message_id, &token, now)? {
                complete(store, &message.message_id, &token, "in_band", now)?;
                completed += 1;
                continue;
            }
        }
        pending.push((message, started));
    }
    *rows = pending;
    Ok(completed)
}

fn covered(store: &Store, recipient: &Rec, message: &MessageRow) -> Result<bool, String> {
    if message.from_kind != SenderKind::System
        || message.kind != MessageKind::Status
        || message.event != Some(SystemEvent::Settled)
        || message.relation != Relation::System
        || message.authority != Authority::Advisory
        || message.from_worker_id.is_some()
        || message.from_generation.is_some()
        || message.from_path != "system"
        || message.interrupt
        || message.to_worker_id != recipient.0
    {
        return Ok(false);
    }
    let Some(worker) = message.about_worker_id.as_deref() else {
        return Ok(false);
    };
    store
        .lock_connection()?
        .query_row(
            COVERED_SQL,
            (
                &recipient.0,
                recipient.2,
                &recipient.4,
                &message.run_id,
                worker,
                &message.idempotency_key,
            ),
            |row| row.get(0),
        )
        .map_err(|e| e.to_string())
}
