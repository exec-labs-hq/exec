//! Pacing and unattended budget at the existing parked personal-root delivery seam.
use super::{MessageRow, Rec, Store};
use exec_domain::orchestration::message::{MessageKind, SenderKind};
use exec_domain::orchestration::wake::{
    decide_personal, ParentAvailability, WakeDecision, WakeInputs, WakeSkip,
};

/// Called after claiming the batch and before attempting delivery. A failed send
/// spends budget too. Other recipients keep the existing delivery behavior.
pub(super) fn admit(
    store: &Store,
    recipient: &Rec,
    rows: &[(&MessageRow, Option<i64>)],
    now: i64,
) -> Result<bool, String> {
    let db = store.lock_connection()?;
    let run: Option<(String, bool)> = {
        let mut statement=db.prepare(
            "SELECT run.id,(run.phase='running' AND thread.state='active' AND thread.deleted_at IS NULL
            AND chat.archived_at IS NULL AND chat.deleted_at IS NULL) FROM orchestration_workers root
         JOIN runs run ON run.id=root.run_id
         JOIN conversations chat ON chat.id=run.parent_conversation_id AND chat.user_id=run.user_id
         JOIN threads thread ON thread.id=chat.thread_id AND thread.user_id=chat.user_id
         WHERE root.id=?1 AND root.current_generation=?2 AND root.parent_worker_id IS NULL
           AND root.role='orchestrator' AND chat.id=?3 AND chat.thread_id=run.thread_id
           AND chat.purpose='personal' AND thread.kind='task' AND thread.loop_id IS NULL
           AND run.repository_id IS NULL",
        ).map_err(|e|e.to_string())?;
        let mut found = statement
            .query_map((&recipient.0, recipient.2, &recipient.4), |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .map_err(|e| e.to_string())?;
        found.next().transpose().map_err(|e| e.to_string())?
    };
    let Some((run, active)) = run else {
        return Ok(true);
    };
    if !active {
        return Ok(false);
    }
    // A person's explicit instruction is not unattended progress. Interrupts
    // retain the pump's existing priority and never wait for autonomous budget.
    if rows.iter().any(|(m, started)| {
        m.interrupt
            || started.is_some()
            || (m.from_kind == SenderKind::User
                && matches!(m.kind, MessageKind::Directive | MessageKind::Answer))
    }) {
        return Ok(true);
    }
    let (last,spent,paused):(i64,i64,bool)=db.query_row(
        "SELECT COALESCE(MAX(last_wake_at_ms),0),COALESCE(MAX(wakes_in_window),0),COALESCE(MAX(paused_at_ms IS NOT NULL),0) FROM orchestration_parent_wakes WHERE run_id=?1",
        [&run],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?)),
    ).map_err(|e|e.to_string())?;
    drop(db);
    let pending = rows.len() as i64;
    let inputs = WakeInputs {
        parent: ParentAvailability::Ready,
        parent_gone: false,
        pending_mail: pending,
        // Delivery, not inbox acknowledgement, is the progress cursor here.
        pending_mail_at_last_wake: 0,
        oldest_unread_mail_at_ms: rows.iter().map(|(m, _)| m.created_at_ms).min(),
        stalled_workers: 0,
        stalled_workers_at_last_wake: 0,
        has_outstanding_work: pending > 0,
        last_wake_at_ms: last,
        autonomous_wakes: spent,
        now_ms: now,
    };
    match decide_personal(&inputs) {
        WakeDecision::Wake(_) if !paused => {
            store.record_parent_wake(&run, pending, 0, now)?;
            Ok(true)
        }
        WakeDecision::Skip(WakeSkip::AwaitingHuman) => {
            store.pause_personal_wakes_if_exhausted(&run, now)?;
            Ok(false)
        }
        _ => Ok(false),
    }
}
