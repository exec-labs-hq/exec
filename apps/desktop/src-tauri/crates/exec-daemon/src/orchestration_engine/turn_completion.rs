//! Managed turn completion is not whole-task completion for coordinators.
use super::executor_managed::TurnEndOutcome;
use super::executor_select::SwarmExecutors;
use super::settle::active_worker_facts;
use exec_domain::orchestration::message::{
    Authority, MessageKind, Outcome, Relation, ResultSource, SenderKind, SystemEvent,
};
use exec_domain::orchestration::service::OrchestrationService;
use exec_domain::store::orchestration::{insert_message, InsertOutcome, NewMessage, Sender};
use exec_domain::store::Store;
const TURN_END_REMINDER: &str = "Your turn ended without calling `orchestration_send` with `kind: \"result\"`. If your task is complete, report your result to `\"parent\"` now; otherwise continue working.";

#[cfg(test)]
#[path = "personal_question_tests.rs"]
mod personal_question_tests;

#[path = "personal_question_wait.rs"]
mod personal_question_wait;

#[allow(clippy::too_many_arguments)]
pub fn on_managed_turn_ended(
    store: &Store,
    service: &OrchestrationService,
    executors: &SwarmExecutors,
    worker_id: &str,
    generation: i64,
    interrupted: bool,
    last_assistant_text: Option<&str>,
    now_ms: i64,
) -> Result<TurnEndOutcome, String> {
    if interrupted {
        return Ok(TurnEndOutcome::InterruptedIgnored);
    }
    let Some((run_id, path, parent_id, _parent_path, state, conv_id)) =
        active_worker_facts(store, worker_id, generation)?
    else {
        return Ok(TurnEndOutcome::AlreadySettlingOrEnded);
    };
    if state != "active" {
        return Ok(TurnEndOutcome::AlreadySettlingOrEnded);
    }
    if personal_question_wait::park(store, worker_id, generation, now_ms)? {
        return Ok(TurnEndOutcome::WaitingForAnswer);
    }
    if let Some(outcome) =
        park_coordinator(store, worker_id, generation, parent_id.is_empty(), now_ms)?
    {
        return Ok(outcome);
    }
    let nudge_key = format!("turn-nudge:{worker_id}:{generation}");
    if insert_turn_nudge(
        store,
        (&run_id, worker_id, generation, &path, &nudge_key),
        now_ms,
    )? {
        if let Some(cid) = conv_id.as_deref() {
            let _ = executors
                .managed
                .deliver_prompt(cid, TURN_END_REMINDER, now_ms);
        }
        return Ok(TurnEndOutcome::Nudged);
    }
    let fallback =
        "Worker ended its second turn without calling orchestration_send(kind=\"result\").";
    let summary = last_assistant_text
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(fallback);
    let Some(cid) = conv_id.as_deref() else {
        return Err("Worker conversation is missing".into());
    };
    match service.send_fallback(
        cid,
        summary,
        &format!("fallback:{worker_id}:{generation}"),
        now_ms,
    ) {
        Ok(_) => {}
        Err(e) if e.code == "children_outstanding" => {
            return park_coordinator(store, worker_id, generation, false, now_ms)?
                .ok_or_else(|| "Worker children changed during settlement".into());
        }
        Err(e) => return Err(e.code.into()),
    }
    let _ = super::settle::pass(store, service, executors, now_ms)?;
    Ok(TurnEndOutcome::FallbackSettled)
}

fn insert_turn_nudge(
    store: &Store,
    (run_id, worker_id, generation, path, key): (&str, &str, i64, &str, &str),
    now_ms: i64,
) -> Result<bool, String> {
    let mut guard = store.lock_connection()?;
    let tx = guard.transaction().map_err(|e| e.to_string())?;
    let outcome = insert_message(
        &tx,
        &NewMessage {
            run_id,
            from: Sender {
                kind: SenderKind::System,
                worker_id: Some(worker_id),
                generation: Some(generation),
                path,
            },
            to_worker_id: worker_id,
            to_path: path,
            relation: Relation::System,
            kind: MessageKind::Status,
            authority: Authority::Advisory,
            re_message_id: None,
            interrupt: false,
            outcome: None,
            metrics_json: None,
            text: TURN_END_REMINDER,
            artifacts_json: "[]",
            idempotency_key: key,
            event: Some(SystemEvent::Nudged),
            about_worker_id: Some(worker_id),
            result_source: None,
            report_id: None,
            now_ms,
        },
    )?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(matches!(outcome, InsertOutcome::Inserted(_)))
}

fn park_coordinator(
    store: &Store,
    worker_id: &str,
    generation: i64,
    root: bool,
    now_ms: i64,
) -> Result<Option<TurnEndOutcome>, String> {
    let mut guard = store.lock_connection()?;
    let tx = guard.transaction().map_err(|e| e.to_string())?;
    let outstanding: bool = tx
        .query_row(
            "SELECT EXISTS(
                 SELECT 1 FROM orchestration_workers
                 WHERE parent_worker_id = ?1 AND state IN ('starting', 'active')
             ) OR EXISTS(
                 SELECT 1 FROM orchestration_queued_requests
                 WHERE parent_worker_id = ?1
             )",
            [worker_id],
            |row| row.get(0),
        )
        .map_err(|e| e.to_string())?;
    if !root && !outstanding {
        return Ok(None);
    }
    let phase = if outstanding { "waiting" } else { "idle" };
    tx.execute(
        "UPDATE orchestration_workers
         SET turn_phase = ?3, idle_reason = NULL, updated_at_ms = ?4
         WHERE id = ?1 AND current_generation = ?2
           AND state = 'active' AND turn_phase <> 'settling'",
        (worker_id, generation, phase, now_ms),
    )
    .map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(Some(if outstanding {
        TurnEndOutcome::WaitingForChildren
    } else {
        TurnEndOutcome::RootIdle
    }))
}

#[allow(clippy::too_many_arguments)]
pub(super) fn insert_fallback_result(
    store: &Store,
    run_id: &str,
    worker_id: &str,
    generation: i64,
    path: &str,
    parent_id: &str,
    parent_path: &str,
    outcome: Outcome,
    text: &str,
    now_ms: i64,
) -> Result<(), String> {
    if parent_id.is_empty() {
        return Ok(());
    }
    let key = format!("fallback:{worker_id}:{generation}");
    let mut guard = store.lock_connection()?;
    let tx = guard.transaction().map_err(|e| e.to_string())?;
    let _ = insert_message(
        &tx,
        &NewMessage {
            run_id,
            from: Sender {
                kind: SenderKind::Agent,
                worker_id: Some(worker_id),
                generation: Some(generation),
                path,
            },
            to_worker_id: parent_id,
            to_path: parent_path,
            relation: Relation::Child,
            kind: MessageKind::Result,
            authority: Authority::Advisory,
            re_message_id: None,
            interrupt: false,
            outcome: Some(outcome),
            metrics_json: None,
            text,
            artifacts_json: "[]",
            idempotency_key: &key,
            event: None,
            about_worker_id: Some(worker_id),
            result_source: Some(ResultSource::Fallback),
            report_id: None,
            now_ms,
        },
    )?;
    tx.commit().map_err(|e| e.to_string())
}
