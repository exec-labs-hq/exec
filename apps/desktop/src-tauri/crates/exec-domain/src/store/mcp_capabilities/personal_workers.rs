//! Human answers renew only the current personal worker, without changing its authority.
use super::{issue_in, CapabilityGrant, Store, CAPABILITY_GRACE_MS, MAX_CAPABILITY_MS};
use crate::orchestration::message::{MessageKind, SenderKind};
use crate::orchestration::role_snapshot::RoleSnapshot;
use crate::orchestration::types::OrchestrationAccess;
use crate::store::orchestration::{lease_holder, LeaseKind, MessageRow};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior};

struct WorkerGrant {
    run: String,
    access: OrchestrationAccess,
    expires: i64,
}

type WorkerFacts = (
    String,
    String,
    i64,
    String,
    String,
    String,
    String,
    i64,
    String,
);

fn eligible(
    db: &Connection,
    user: &str,
    thread: &str,
    conversation: &str,
    now: i64,
) -> Result<Option<WorkerGrant>, String> {
    let facts:Option<WorkerFacts>=db.query_row(
        "SELECT run.id,cap.orchestration,cap.expires_at_ms,worker.role,worker.role_snapshot_json,
          worker.mutation_capability,worker.id,worker.current_generation,
          COALESCE(worker.child_worktree_id,
            (SELECT ancestor.child_worktree_id FROM orchestration_workers ancestor
             WHERE ancestor.run_id=worker.run_id AND ancestor.isolation='worktree'
               AND substr(worker.path,1,length(ancestor.path)+1)=ancestor.path||'/'
             ORDER BY length(ancestor.path) DESC LIMIT 1),run.thread_id)
         FROM mcp_conversation_capabilities cap
         JOIN conversations child ON child.id=cap.conversation_id AND child.user_id=cap.user_id AND child.thread_id=cap.thread_id
         JOIN orchestration_worker_attempts attempt ON attempt.child_conversation_id=child.id
         JOIN orchestration_workers worker ON worker.id=attempt.worker_id AND worker.current_generation=attempt.generation
         JOIN runs run ON run.id=worker.run_id AND run.id=cap.run_id AND run.user_id=cap.user_id AND run.thread_id=cap.thread_id
         JOIN conversations chat ON chat.id=run.parent_conversation_id AND chat.user_id=run.user_id AND chat.thread_id=run.thread_id
         JOIN threads thread ON thread.id=run.thread_id AND thread.user_id=run.user_id
         JOIN orchestration_workers root ON root.run_id=run.id AND root.parent_worker_id IS NULL AND root.role='orchestrator'
         WHERE cap.user_id=?1 AND cap.thread_id=?2 AND cap.conversation_id=?3
           AND cap.revoked_at_ms IS NULL AND cap.external_session_id IS NULL
           AND cap.orchestration IN ('member','delegate') AND cap.readback_until_ms IS NULL
           AND cap.issued_at_ms>=attempt.started_at_ms
           AND child.deleted_at IS NULL AND child.archived_at IS NULL AND child.state NOT IN ('closed','failed')
           AND attempt.state='running' AND attempt.interface_mode='managed' AND child.harness_id=attempt.harness_id
           AND worker.parent_worker_id IS NOT NULL AND worker.state='active' AND worker.turn_phase<>'settling'
           AND worker.children_closed_at_ms IS NULL AND run.phase='running' AND run.children_closed_at_ms IS NULL
           AND run.repository_id IS NULL AND thread.repository_id IS NULL AND thread.kind='task' AND thread.loop_id IS NULL
           AND thread.state='active' AND thread.deleted_at IS NULL AND chat.purpose='personal'
           AND chat.archived_at IS NULL AND chat.deleted_at IS NULL AND root.state='active' AND root.children_closed_at_ms IS NULL
           AND NOT EXISTS(SELECT 1 FROM orchestration_stop_operation_targets target
             JOIN orchestration_stop_operations operation ON operation.operation_id=target.operation_id
             WHERE target.worker_id=worker.id AND target.generation=worker.current_generation AND operation.state<>'completed')",
        (user,thread,conversation),|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?,r.get(5)?,r.get(6)?,r.get(7)?,r.get(8)?)),
    ).optional().map_err(|e|e.to_string())?;
    let Some((run, access, expires, role, snapshot, mutation, worker, generation, key)) = facts
    else {
        return Ok(None);
    };
    let snapshot = RoleSnapshot::from_json(&snapshot)?;
    let expected = if snapshot.can_delegate && role == "orchestrator" {
        OrchestrationAccess::Delegate
    } else if !snapshot.can_delegate && role == "worker" {
        OrchestrationAccess::Member
    } else {
        return Ok(None);
    };
    if access != expected.as_str() || snapshot.mutation.as_str() != mutation {
        return Ok(None);
    }
    if mutation == "mutating"
        && !lease_holder(db, &key, now)?.is_some_and(|lease| {
            lease.worker_id == worker
                && lease.generation == generation
                && lease.kind == LeaseKind::Worker
        })
    {
        return Ok(None);
    }
    Ok(Some(WorkerGrant {
        run,
        access: expected,
        expires,
    }))
}

pub(in crate::store) fn renew_after_answer(
    db: &Connection,
    user: &str,
    answer: &MessageRow,
    now: i64,
) -> Result<(), String> {
    if answer.from_kind != SenderKind::User || answer.kind != MessageKind::Answer {
        return Ok(());
    }
    let Some(re) = answer.re_message_id.as_deref() else {
        return Ok(());
    };
    let bound:Option<(String,String)>=db.query_row(
        "SELECT child.thread_id,child.id FROM orchestration_messages question
         JOIN orchestration_workers worker ON worker.id=question.from_worker_id AND worker.current_generation=question.from_generation
         JOIN orchestration_worker_attempts attempt ON attempt.worker_id=worker.id AND attempt.generation=worker.current_generation
         JOIN conversations child ON child.id=attempt.child_conversation_id
         WHERE question.message_id=?1 AND question.run_id=?2 AND question.from_worker_id=?3
           AND question.from_kind='agent' AND question.kind='question' AND question.to_worker_id=worker.parent_worker_id
           AND question.resolution='answered' AND question.resolved_at_ms=?4",
        (re,&answer.run_id,&answer.to_worker_id,now),|r|Ok((r.get(0)?,r.get(1)?)),
    ).optional().map_err(|e|e.to_string())?;
    let Some((thread, conversation)) = bound else {
        return Ok(());
    };
    if eligible(db, user, &thread, &conversation, now)?.is_some() {
        db.execute("UPDATE mcp_conversation_capabilities SET expires_at_ms=?2 WHERE conversation_id=?1 AND revoked_at_ms IS NULL",
            (&conversation,now.saturating_add(MAX_CAPABILITY_MS))).map_err(|e|e.to_string())?;
    }
    Ok(())
}

impl Store {
    /// Called only under the native attachment gate after confirming this session is detached.
    pub(crate) fn issue_personal_worker_resume_capability(
        &self,
        user: &str,
        thread: &str,
        conversation: &str,
        now: i64,
    ) -> Result<Option<String>, String> {
        let mut db = self.lock_connection()?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|e| e.to_string())?;
        let Some(grant) =
            eligible(&tx, user, thread, conversation, now)?.filter(|g| g.expires > now)
        else {
            return Ok(None);
        };
        let secret = issue_in(
            &tx,
            user,
            thread,
            conversation,
            &CapabilityGrant {
                run_id: Some(grant.run),
                orchestration: grant.access,
                deadline_at_ms: grant.expires.saturating_sub(CAPABILITY_GRACE_MS),
            },
            now,
        )?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(Some(secret))
    }
}
