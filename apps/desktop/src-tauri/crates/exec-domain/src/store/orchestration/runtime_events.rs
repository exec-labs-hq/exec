use rusqlite::{params, OptionalExtension, Transaction, TransactionBehavior};

use crate::harness_host::protocol::{HarnessRuntimeEvent, HarnessRuntimeEventType};

use super::super::{db_error, Store};
use super::attempts::settle_worker_attempt_in_transaction;

const MAX_CONTENT_DELTAS_PER_ATTEMPT: i64 = 256;

/// One ordered canonical runtime event emitted by a terminal worker attempt.
#[derive(Debug, Clone)]
pub struct TerminalRuntimeEvent {
    pub sequence: i64,
    pub event: HarnessRuntimeEvent,
}

impl Store {
    /// Append canonical terminal-runtime events for one live PTY attempt.
    ///
    /// The stored projection has no terminal text. It records only generated,
    /// typed runtime facts, while the private PTY stream remains the output
    /// transport. This bounds both persistence and replay work.
    pub(crate) fn append_terminal_runtime_events(
        &self,
        worker_id: &str,
        generation: i64,
        events: &[HarnessRuntimeEvent],
    ) -> Result<bool, String> {
        let mut guard = self.lock_connection()?;
        let transaction = guard
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        if !attempt_is_running(&transaction, worker_id, generation)? {
            return Ok(false);
        }
        let mut changed = false;
        for event in events {
            changed |= append_runtime_event(&transaction, worker_id, generation, event)?;
        }
        transaction.commit().map_err(db_error)?;
        Ok(changed)
    }

    /// Atomically persist canonical terminal events and settle the matching
    /// worker attempt. Neither can win without the other.
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn settle_terminal_worker_attempt(
        &self,
        worker_id: &str,
        generation: i64,
        state: &str,
        failure_code: Option<&str>,
        fallback_summary: Option<&str>,
        now_ms: i64,
        events: &[HarnessRuntimeEvent],
    ) -> Result<bool, String> {
        let mut guard = self.lock_connection()?;
        let transaction = guard
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        if attempt_is_settleable(&transaction, worker_id, generation)? {
            maybe_post_terminal_fallback_result(
                &transaction,
                worker_id,
                generation,
                state,
                failure_code,
                fallback_summary,
                now_ms,
            )?;
        }
        let changed = settle_worker_attempt_in_transaction(
            &transaction,
            worker_id,
            generation,
            state,
            failure_code,
            now_ms,
        )?;
        if changed {
            for event in events {
                append_terminal_event(&transaction, worker_id, generation, event)?;
            }
        }
        transaction.commit().map_err(db_error)?;
        Ok(changed)
    }

    /// Read only this user's canonical terminal-runtime events, in durable
    /// sequence order. This is intentionally not a Harness Host session read.
    pub fn terminal_runtime_events(
        &self,
        user_id: &str,
        worker_id: &str,
        generation: i64,
    ) -> Result<Vec<TerminalRuntimeEvent>, String> {
        let guard = self.lock_connection()?;
        let mut statement = guard
            .prepare(
                "SELECT event.sequence, event_json
                 FROM orchestration_terminal_runtime_events AS event
                 JOIN orchestration_workers AS worker ON worker.id = event.worker_id
                 JOIN runs AS run ON run.id = worker.run_id
                 WHERE event.worker_id = ?1 AND event.generation = ?2 AND run.user_id = ?3
                 ORDER BY event.sequence",
            )
            .map_err(db_error)?;
        let rows = statement
            .query_map(params![worker_id, generation, user_id], |row| {
                Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(db_error)?;
        rows.map(|row| {
            let (sequence, event_json) = row.map_err(db_error)?;
            let event = serde_json::from_str(&event_json)
                .map_err(|_| "terminal runtime event is corrupt".to_string())?;
            Ok(TerminalRuntimeEvent { sequence, event })
        })
        .collect()
    }
}

fn attempt_is_running(
    transaction: &Transaction<'_>,
    worker_id: &str,
    generation: i64,
) -> Result<bool, String> {
    transaction
        .query_row(
            "SELECT 1 FROM orchestration_worker_attempts
             WHERE worker_id = ?1 AND generation = ?2 AND state = 'running'",
            params![worker_id, generation],
            |_| Ok(()),
        )
        .optional()
        .map(|present| present.is_some())
        .map_err(db_error)
}

fn attempt_is_settleable(
    transaction: &Transaction<'_>,
    worker_id: &str,
    generation: i64,
) -> Result<bool, String> {
    transaction
        .query_row(
            "SELECT 1 FROM orchestration_worker_attempts
             WHERE worker_id = ?1 AND generation = ?2 AND state IN ('admitting', 'running')",
            params![worker_id, generation],
            |_| Ok(()),
        )
        .optional()
        .map(|present| present.is_some())
        .map_err(db_error)
}

type WorkerParentPaths = (String, Option<String>, Option<String>, Option<String>);

fn maybe_post_terminal_fallback_result(
    transaction: &Transaction<'_>,
    worker_id: &str,
    generation: i64,
    state: &str,
    failure_code: Option<&str>,
    fallback_summary: Option<&str>,
    now_ms: i64,
) -> Result<(), String> {
    if super::finalize::reported_ending(transaction, worker_id)?.is_some() {
        return Ok(());
    }
    let row: Option<WorkerParentPaths> = transaction
        .query_row(
            "SELECT worker.run_id, worker.path, worker.parent_worker_id, parent.path
             FROM orchestration_workers AS worker
             LEFT JOIN orchestration_workers AS parent ON parent.id = worker.parent_worker_id
             WHERE worker.id = ?1",
            params![worker_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .optional()
        .map_err(db_error)?;
    let Some((run_id, Some(worker_path), Some(parent_id), Some(parent_path))) = row else {
        return Ok(());
    };
    let outcome = if state == "failed" {
        crate::orchestration::message::Outcome::Failed
    } else {
        crate::orchestration::message::Outcome::Ok
    };
    let default_text = match failure_code {
        Some(code) => format!("Terminal session ended ({code})."),
        None => format!("Terminal session ended ({state})."),
    };
    let text = fallback_summary
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&default_text);
    let key = format!("fallback:{worker_id}:{generation}");
    let _ = super::messages::insert_message(
        transaction,
        &super::messages::NewMessage {
            run_id: &run_id,
            from: super::messages::Sender {
                kind: crate::orchestration::message::SenderKind::Agent,
                worker_id: Some(worker_id),
                generation: Some(generation),
                path: &worker_path,
            },
            to_worker_id: &parent_id,
            to_path: &parent_path,
            relation: crate::orchestration::message::Relation::Child,
            kind: crate::orchestration::message::MessageKind::Result,
            authority: crate::orchestration::message::Authority::Advisory,
            re_message_id: None,
            interrupt: false,
            outcome: Some(outcome),
            metrics_json: None,
            text,
            artifacts_json: "[]",
            idempotency_key: &key,
            event: None,
            about_worker_id: Some(worker_id),
            result_source: Some(crate::orchestration::message::ResultSource::Fallback),
            report_id: None,
            now_ms,
        },
    )?;
    Ok(())
}

fn append_runtime_event(
    transaction: &Transaction<'_>,
    worker_id: &str,
    generation: i64,
    event: &HarnessRuntimeEvent,
) -> Result<bool, String> {
    if event.type_ == HarnessRuntimeEventType::ContentDelta {
        let deltas: i64 = transaction
            .query_row(
                "SELECT COUNT(*) FROM orchestration_terminal_runtime_events
                 WHERE worker_id = ?1 AND generation = ?2 AND event_type = 'content.delta'",
                params![worker_id, generation],
                |row| row.get(0),
            )
            .map_err(db_error)?;
        if deltas >= MAX_CONTENT_DELTAS_PER_ATTEMPT {
            return Ok(false);
        }
    }
    append_terminal_event(transaction, worker_id, generation, event)
}

fn append_terminal_event(
    transaction: &Transaction<'_>,
    worker_id: &str,
    generation: i64,
    event: &HarnessRuntimeEvent,
) -> Result<bool, String> {
    let event_json =
        serde_json::to_string(event).map_err(|_| "terminal runtime encoding failed")?;
    let changed = transaction
        .execute(
            "INSERT OR IGNORE INTO orchestration_terminal_runtime_events(
               worker_id, generation, sequence, event_id, turn_id, event_type, event_json, created_at_ms
             ) SELECT ?1, ?2, COALESCE(MAX(sequence), 0) + 1, ?3, ?4, ?5, ?6, ?7
                 FROM orchestration_terminal_runtime_events
                 WHERE worker_id = ?1 AND generation = ?2",
            params![
                worker_id,
                generation,
                event.event_id,
                event.turn_id.as_deref().ok_or("terminal runtime event has no turn id")?,
                event.type_.to_string(),
                event_json,
                event.created_at,
            ],
        )
        .map_err(db_error)?;
    Ok(changed > 0)
}
