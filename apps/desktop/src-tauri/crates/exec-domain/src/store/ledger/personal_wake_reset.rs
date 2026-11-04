//! Only a newly accepted human boundary grants a personal parent another wake batch.

use super::*;

pub(super) fn reset_after_human_turn(
    transaction: &Transaction<'_>,
    input: &BeginUserTurn<'_>,
    outcome: &AppendOutcome,
) -> Result<(), LedgerError> {
    if !matches!(outcome, AppendOutcome::Appended { .. })
        || input.item.source != ItemSource::User
        || input.item.kind != ItemKind::UserMessage
        || input.item.content_origin != ContentOrigin::HumanProvided
        || input.item.parent_item_id.is_some()
    {
        return Ok(());
    }
    transaction.execute(
        "UPDATE orchestration_parent_wakes
         SET wakes_in_window=0,paused_at_ms=NULL,last_skip_reason=NULL,updated_at_ms=?4
         WHERE run_id IN (
           SELECT run.id FROM runs AS run
           JOIN conversations AS parent ON parent.id=run.parent_conversation_id
           JOIN threads AS thread ON thread.id=parent.thread_id
           JOIN conversation_turns AS turn ON turn.conversation_id=parent.id
           WHERE parent.id=?1 AND parent.user_id=?2 AND parent.purpose='personal'
             AND parent.deleted_at IS NULL AND parent.archived_at IS NULL
             AND thread.user_id=?2 AND thread.kind='task' AND thread.repository_id IS NULL
             AND thread.loop_id IS NULL AND thread.deleted_at IS NULL AND thread.state='active'
             AND run.user_id=?2 AND run.thread_id=thread.id AND run.trigger='chat'
             AND run.repository_id IS NULL AND run.loop_id IS NULL AND run.phase<>'settled'
             AND turn.id=?3 AND turn.user_item_id=?5
             AND NOT EXISTS (
               SELECT 1 FROM orchestration_worker_attempts AS attempt
               JOIN orchestration_workers AS worker ON worker.id=attempt.worker_id
               WHERE attempt.child_conversation_id=parent.id AND worker.parent_worker_id IS NOT NULL
             )
         )",
        params![
            input.item.conversation_id,
            input.item.user_id,
            input.turn.id,
            input.item.now.saturating_mul(1000),
            input.item.id,
        ],
    )?;
    Ok(())
}
