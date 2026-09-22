use rusqlite::{params, Connection, OptionalExtension, Row};

use super::super::db_error;
use super::types::{
    InterfaceMode, MutationCapability, WorkerLiveness, WorkerView, MAX_TITLE_BYTES, QUIET_AFTER_MS,
};
use super::WorkerRole;

pub fn worker_from_row(row: &Row<'_>, now_ms: i64) -> rusqlite::Result<WorkerView> {
    let worker_updated_at_ms: i64 = row.get(8)?;
    let attempt_state: String = row.get(14)?;
    let interface_mode = InterfaceMode::parse(&row.get::<_, String>(9)?);
    let conversation_state: Option<String> = row.get(19)?;
    let activity_state: Option<String> = row.get(22)?;
    let activity_at_ms: Option<i64> = row.get(23)?;
    let role: String = row.get(27)?;
    let role = WorkerRole::parse(&role).ok_or_else(|| {
        rusqlite::Error::InvalidColumnType(27, "role".to_string(), rusqlite::types::Type::Text)
    })?;
    let status_state: Option<String> = row.get(28)?;
    let status_state = match status_state.as_deref() {
        Some(value) => Some(WorkerLiveness::parse(value).ok_or_else(|| {
            rusqlite::Error::InvalidColumnType(
                28,
                "status_state".to_string(),
                rusqlite::types::Type::Text,
            )
        })?),
        None => None,
    };
    // The ledger stores seconds. Converting here, once, is why nothing
    // downstream has to remember which unit it is holding.
    let conversation_updated_at_ms: Option<i64> =
        row.get::<_, Option<i64>>(20)?.map(|seconds| seconds * 1000);
    // A managed worker's clock is its conversation; a terminal worker's clock is
    // its own last activity fact, because it has no conversation to read.
    let last_event_at_ms = conversation_updated_at_ms
        .or(activity_at_ms)
        .unwrap_or(worker_updated_at_ms)
        .max(worker_updated_at_ms);

    Ok(WorkerView {
        id: row.get(0)?,
        parent_worker_id: row.get(26)?,
        role,
        role_id: row.get(1)?,
        role_name: row.get(2)?,
        planner: row.get::<_, i64>(3)? != 0,
        title: row.get(4)?,
        mutation_capability: MutationCapability::parse(&row.get::<_, String>(5)?),
        liveness: derive_liveness(
            interface_mode,
            &attempt_state,
            conversation_state.as_deref(),
            activity_state.as_deref(),
            last_event_at_ms,
            now_ms,
        ),
        generation: row.get(7)?,
        interface_mode,
        harness_id: row.get(10)?,
        model_id: row.get(11)?,
        model_effort: row.get(12)?,
        conversation_id: row.get(13)?,
        terminal_slot_id: row.get(24)?,
        exec_task_id: row.get(25)?,
        last_activity: None,
        latest_report: None,
        latest_report_source: None,
        latest_report_revision: None,
        status_state,
        headline: row.get(29)?,
        task: row.get(30)?,
        last_event_at_ms,
        started_at_ms: row.get(17)?,
        ended_at_ms: row.get(18)?,
        may_have_mutated: row.get::<_, i64>(16)? != 0,
        failure_code: row.get(15)?,
        holds_write_lease: row.get::<_, Option<String>>(21)?.is_some(),
    })
}

/// One rule for what a worker is doing, derived from facts rather than stored.
///
/// The order matters. An authoritative terminal event always wins. A question
/// blocking the agent always beats a stale activity timestamp. And silence is
/// only ever silence: it becomes `Quiet`, never `Stopped`, because nothing has
/// said the worker stopped.
/// Shared liveness derivation, exposed so the compact digest read and the
/// full run view cannot drift into two different answers for one worker.
pub(super) fn derive_liveness_for_row(
    interface_mode: InterfaceMode,
    attempt_state: &str,
    conversation_state: Option<&str>,
    activity_state: Option<&str>,
    last_event_at_ms: i64,
    now_ms: i64,
) -> WorkerLiveness {
    derive_liveness(
        interface_mode,
        attempt_state,
        conversation_state,
        activity_state,
        last_event_at_ms,
        now_ms,
    )
}

fn derive_liveness(
    interface_mode: InterfaceMode,
    attempt_state: &str,
    conversation_state: Option<&str>,
    activity_state: Option<&str>,
    last_event_at_ms: i64,
    now_ms: i64,
) -> WorkerLiveness {
    match attempt_state {
        "admitting" => return WorkerLiveness::Starting,
        "succeeded" => return WorkerLiveness::Ready,
        "stopped" => return WorkerLiveness::Stopped,
        "failed" => return WorkerLiveness::Failed,
        _ => {}
    }
    // A terminal worker has no conversation ledger, so its running phase comes
    // from the durable activity fact its supervisor writes. Silence is only
    // ever silence: it becomes Quiet, never Stopped, because no terminal event
    // has said the worker ended.
    if interface_mode == InterfaceMode::Terminal {
        return match activity_state {
            Some("waiting_input") => WorkerLiveness::NeedsParent,
            // An idle prompt after a launched task means the turn settled and the
            // result is sitting in the worker's own terminal tab.
            Some("idle") => WorkerLiveness::Ready,
            _ => {
                if now_ms.saturating_sub(last_event_at_ms) > QUIET_AFTER_MS {
                    WorkerLiveness::Quiet
                } else {
                    WorkerLiveness::Working
                }
            }
        };
    }
    match conversation_state {
        // The vendor session is gone. That is an authoritative terminal fact.
        Some("failed") => WorkerLiveness::Failed,
        Some("closed") => WorkerLiveness::Stopped,
        Some("waiting") => WorkerLiveness::NeedsParent,
        // The turn settled and the agent's reply is sitting in its own tab.
        Some("idle") | Some("ready") => WorkerLiveness::Ready,
        Some("working") => {
            if now_ms.saturating_sub(last_event_at_ms) > QUIET_AFTER_MS {
                WorkerLiveness::Quiet
            } else {
                WorkerLiveness::Working
            }
        }
        // Bound but not yet reported on, or a worker with no conversation of
        // its own. Working is what is true; nothing here claims more.
        _ => WorkerLiveness::Working,
    }
}

/// The harness's own last words about what it was doing.
///
/// Read from the transcript the worker already writes, bounded to one short
/// line. Deliberately not every tool event: the parent gets the last meaningful
/// thing, and the full story stays one click away in the worker's own tab.
pub fn latest_activity(
    connection: &Connection,
    conversation_id: &str,
) -> Result<Option<String>, String> {
    let text: Option<String> = connection
        .query_row(
            "SELECT text_content FROM conversation_items
             WHERE conversation_id = ?1 AND deleted_at IS NULL
               AND kind IN ('activity', 'assistant_message')
               AND text_content IS NOT NULL AND text_content <> ''
             ORDER BY sequence DESC LIMIT 1",
            params![conversation_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(db_error)?;
    Ok(text.map(|value| {
        let single_line = value.split('\n').next().unwrap_or("").trim().to_string();
        truncate_chars(&single_line, 120)
    }))
}

/// The latest bounded report supplied by this worker to its parent.
///
/// Terminal bytes are intentionally not persisted. The report is the explicit,
/// structured handoff a worker chose to retain, and therefore remains safe to
/// render after the PTY and xterm renderer have exited.
pub struct LatestReport {
    pub summary: String,
    pub source: String,
    pub revision: i64,
}

pub fn latest_report(
    connection: &Connection,
    worker_id: &str,
    generation: i64,
) -> Result<Option<LatestReport>, String> {
    connection
        .query_row(
            "SELECT summary,source,revision FROM orchestration_worker_reports
             WHERE worker_id = ?1
             ORDER BY (generation = ?2) DESC, (state = 'current') DESC, revision DESC, created_at_ms DESC
             LIMIT 1",
            params![worker_id, generation],
            |row| {
                Ok(LatestReport {
                    summary: row.get(0)?,
                    source: row.get(1)?,
                    revision: row.get(2)?,
                })
            },
        )
        .optional()
        .map_err(db_error)
}

pub fn truncate_title(value: &str) -> String {
    let trimmed = value.trim();
    let fallback = if trimmed.is_empty() {
        "Worker"
    } else {
        trimmed
    };
    truncate_chars(fallback, MAX_TITLE_BYTES / 2)
}

/// Truncate on a character boundary. Bytes would split a multi-byte glyph, and
/// a `STRICT` TEXT column happily stores the broken result.
fn truncate_chars(value: &str, max_chars: usize) -> String {
    if value.chars().count() <= max_chars {
        return value.to_string();
    }
    value
        .chars()
        .take(max_chars.saturating_sub(1))
        .collect::<String>()
        + "…"
}
