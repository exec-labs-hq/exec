//! Native proof of a person's accepted answer, visible to the question's coordinator.
use rusqlite::{params, Connection, OptionalExtension};

use super::{insert_message, MessageKind, NewMessage, Sender, SenderKind};
use crate::orchestration::message::{Authority, Relation};
use crate::store::db_error;
use crate::store::orchestration::MessageRow;

pub(super) fn record(
    db: &Connection,
    user: &str,
    answer: &MessageRow,
    now: i64,
) -> Result<(), String> {
    if answer.from_kind != SenderKind::User || answer.kind != MessageKind::Answer {
        return Ok(());
    }
    let Some(question) = answer.re_message_id.as_deref() else {
        return Ok(());
    };
    let parent:Option<(String,String,String,i64)>=db.query_row(
        "SELECT parent.id,parent.path,worker.path,worker.current_generation
         FROM orchestration_messages question
         JOIN orchestration_workers worker ON worker.id=question.from_worker_id AND worker.run_id=question.run_id
           AND worker.current_generation=question.from_generation
         JOIN orchestration_worker_attempts attempt ON attempt.worker_id=worker.id AND attempt.generation=worker.current_generation
         JOIN conversations child ON child.id=attempt.child_conversation_id
         JOIN runs run ON run.id=worker.run_id
         JOIN conversations chat ON chat.id=run.parent_conversation_id AND chat.user_id=run.user_id AND chat.thread_id=run.thread_id
         JOIN threads thread ON thread.id=run.thread_id AND thread.user_id=run.user_id
         JOIN orchestration_workers root ON root.run_id=run.id AND root.parent_worker_id IS NULL AND root.role='orchestrator'
         JOIN orchestration_workers parent ON parent.id=worker.parent_worker_id AND parent.run_id=run.id
         JOIN orchestration_worker_attempts parent_attempt ON parent_attempt.worker_id=parent.id
           AND parent_attempt.generation=parent.current_generation
         WHERE question.message_id=?1 AND question.run_id=?2 AND run.user_id=?3
           AND question.from_kind='agent' AND question.kind='question' AND question.from_worker_id=?4
           AND question.to_worker_id=parent.id AND question.resolution='answered' AND question.resolved_at_ms=?5
           AND worker.state='active' AND worker.turn_phase<>'settling' AND worker.children_closed_at_ms IS NULL
           AND attempt.state='running' AND child.user_id=run.user_id AND child.thread_id=run.thread_id
           AND child.deleted_at IS NULL AND child.archived_at IS NULL AND child.state NOT IN ('closed','failed')
           AND parent.state='active' AND parent.turn_phase<>'settling' AND parent.children_closed_at_ms IS NULL
           AND parent_attempt.state='running' AND root.state='active' AND root.children_closed_at_ms IS NULL
           AND run.phase='running' AND run.children_closed_at_ms IS NULL AND run.repository_id IS NULL AND run.loop_id IS NULL
           AND chat.purpose='personal' AND chat.deleted_at IS NULL AND chat.archived_at IS NULL
           AND thread.kind='task' AND thread.repository_id IS NULL AND thread.branch='' AND thread.loop_id IS NULL
           AND thread.state='active' AND thread.deleted_at IS NULL
           AND NOT EXISTS(SELECT 1 FROM orchestration_stop_operation_targets target
             JOIN orchestration_stop_operations operation ON operation.operation_id=target.operation_id
             WHERE operation.state='pending' AND (
               (target.worker_id=worker.id AND target.generation=worker.current_generation)
               OR (target.worker_id=parent.id AND target.generation=parent.current_generation)
               OR (target.worker_id=root.id AND target.generation=root.current_generation)))",
        params![question,answer.run_id,user,answer.to_worker_id,now],
        |r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?)),
    ).optional().map_err(db_error)?;
    let Some((parent_id, parent_path, worker_path, generation)) = parent else {
        return Ok(());
    };
    let text = format!(
        "Canonical human answer receipt.\nQuestion: {question}\nAnswer message: {}\nAnswered worker: {worker_path} (generation {generation}).\nThe person answered this exact question in Exec:\n{}",
        answer.message_id, answer.text,
    );
    insert_message(
        db,
        &NewMessage {
            run_id: &answer.run_id,
            from: Sender {
                kind: SenderKind::System,
                worker_id: None,
                generation: None,
                path: "system",
            },
            to_worker_id: &parent_id,
            to_path: &parent_path,
            relation: Relation::System,
            kind: MessageKind::Answer,
            authority: Authority::Advisory,
            re_message_id: Some(question),
            interrupt: false,
            outcome: None,
            metrics_json: None,
            text: &text,
            artifacts_json: "[]",
            idempotency_key: &format!("personal-human-answer:{}", answer.message_id),
            event: None,
            about_worker_id: Some(&answer.to_worker_id),
            result_source: None,
            report_id: None,
            now_ms: now,
        },
    )?;
    Ok(())
}
