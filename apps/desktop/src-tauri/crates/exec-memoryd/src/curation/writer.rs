//! Writer hand-off construction and atomic scan-candidate finalization.

use exec_memory_protocol::{
    errors::MemoryProtocolError, Actor, DecisionAction, DraftedLesson, MemoryDraft,
};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde_json::Value;
use uuid::Uuid;

use crate::fingerprint::{id_for, memory_fingerprint, normalize};
use crate::intake::scan;

use super::writer_relation::{candidate_relation, canonical_scope, relation_name, scope_kind_name};
use super::{checkpoint, confidence, score_retention};

pub fn evidence_is_valid(lesson: &DraftedLesson, story_event_ids: &[String]) -> bool {
    lesson.lesson.is_none()
        || (!lesson.evidence_event_ids.is_empty()
            && lesson
                .evidence_event_ids
                .iter()
                .all(|id| story_event_ids.iter().any(|story_id| story_id == id)))
}

/// Persists L5's exact outcome or review candidate and the terminal job state
/// in one transaction. Exact outcomes take precedence over a `skip` decision.
pub fn commit_drafted_lesson(
    conn: &mut Connection,
    job_id: &str,
    lesson: &DraftedLesson,
    now: i64,
) -> Result<Value, MemoryProtocolError> {
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(internal)?;
    let stored: Option<(String, Option<String>)> = tx
        .query_row(
            "SELECT status, result_json FROM sync_queue WHERE id = ?1 AND work_kind = 'curate_trajectory'",
            [job_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(internal)?;
    if let Some((status, result)) = stored {
        if status == "completed" || status == "complete" {
            return result
                .ok_or_else(|| {
                    MemoryProtocolError::Internal("Completed curation job has no result".into())
                })
                .and_then(|value| serde_json::from_str(&value).map_err(internal));
        }
        if status == "cancelled" || status == "failed" {
            return Err(MemoryProtocolError::InvalidRequest(
                "Curation job is no longer writable".into(),
            ));
        }
    }
    let (trajectory_id, fingerprint) = checkpoint::subject_and_fingerprint(&tx, job_id)?;
    let (candidate_id, intake_outcome) = match lesson.lesson.as_ref() {
        None => (None, None),
        Some(raw) => {
            let draft =
                MemoryDraft::tidy(raw.clone()).map_err(MemoryProtocolError::InvalidRequest)?;
            super::writer_scope::validate(&tx, job_id, &trajectory_id, &draft)?;
            validate_evidence(&tx, &trajectory_id, &lesson.evidence_event_ids)?;
            let actor = Actor::agent(Some(lesson.writer_harness_id.clone()));
            match scan::apply_exact_outcome(&tx, &draft, &actor)? {
                Some(outcome) => (None, Some(outcome)),
                None if is_skip(lesson) => (None, None),
                None => {
                    let scores = score_retention::l1_scores(&tx, job_id)?;
                    let confidence = confidence::score(&tx, &trajectory_id)?;
                    (
                        Some(insert_scan_candidate(
                            &tx,
                            &trajectory_id,
                            &draft,
                            lesson,
                            scores.as_deref(),
                            confidence,
                            now,
                        )?),
                        None,
                    )
                }
            }
        }
    };
    let result = serde_json::json!({
        "lesson": lesson,
        "candidate_id": candidate_id,
        "outcome": intake_outcome,
    });
    finish_terminal(&tx, job_id, &trajectory_id, &fingerprint, &result, now)?;
    tx.commit().map_err(internal)?;
    Ok(result)
}

fn insert_scan_candidate(
    tx: &rusqlite::Transaction<'_>,
    trajectory_id: &str,
    draft: &MemoryDraft,
    lesson: &DraftedLesson,
    scores: Option<&str>,
    confidence: f64,
    now: i64,
) -> Result<String, MemoryProtocolError> {
    let (relation, target_memory_id) = candidate_relation(tx, draft, lesson)?;
    let scope_id = canonical_scope(draft);
    let candidate_id = candidate_id(draft, trajectory_id, lesson, scope_id.as_deref());
    let content_hash = memory_fingerprint(&draft.title, &draft.lines);
    let inserted = tx.execute(
        "INSERT INTO memory_candidates
         (id, scope_kind, scope_id, title, body, labels, applies_when, refs_json, status, origin,
          confidence, content_hash, created_at, source_trajectory_id, relation, target_memory_id,
          writer_harness_id, scores_json)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'pending', 'scan', ?16, ?9, ?10, ?11, ?12, ?13, ?14, ?15)
         ON CONFLICT(id) DO NOTHING",
        params![
            candidate_id,
            scope_kind_name(draft.scope_kind),
            scope_id,
            draft.title,
            draft.body(),
            draft.labels.join(" "),
            draft.applies_when,
            serde_json::to_string(&draft.refs).map_err(internal)?,
            content_hash,
            now,
            trajectory_id,
            relation_name(relation),
            target_memory_id,
            lesson.writer_harness_id,
            scores,
            confidence,
        ],
    )
    .map_err(internal)?;
    if inserted == 0 {
        return Ok(candidate_id);
    }
    for event_id in &lesson.evidence_event_ids {
        tx.execute(
            "INSERT INTO memory_evidence (id, candidate_id, event_id, summary)
             VALUES (?1, ?2, ?3, 'Writer evidence')",
            params![format!("ev_{}", Uuid::new_v4()), candidate_id, event_id],
        )
        .map_err(internal)?;
    }
    Ok(candidate_id)
}

fn candidate_id(
    draft: &MemoryDraft,
    trajectory_id: &str,
    lesson: &DraftedLesson,
    scope_id: Option<&str>,
) -> String {
    let scope = format!(
        "{}:{}",
        scope_kind_name(draft.scope_kind),
        scope_id.unwrap_or_default()
    );
    let title = normalize(&draft.title);
    let lines = memory_fingerprint("", &draft.lines);
    let evidence = lesson.evidence_event_ids.join(",");
    id_for("cand", &[&scope, &title, &lines, trajectory_id, &evidence])
}

fn is_skip(lesson: &DraftedLesson) -> bool {
    matches!(
        lesson.decision.as_ref().map(|decision| decision.action),
        Some(DecisionAction::Skip)
    )
}

fn validate_evidence(
    tx: &rusqlite::Transaction<'_>,
    trajectory_id: &str,
    evidence_event_ids: &[String],
) -> Result<(), MemoryProtocolError> {
    if evidence_event_ids.is_empty() {
        return Err(MemoryProtocolError::InvalidRequest(
            "Writer lesson needs evidence events".into(),
        ));
    }
    for event_id in evidence_event_ids {
        let found: Option<i64> = tx
            .query_row(
                "SELECT 1 FROM trajectory_events WHERE id = ?1 AND trajectory_id = ?2 AND is_active = 1",
                params![event_id, trajectory_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(internal)?;
        if found.is_none() {
            return Err(MemoryProtocolError::InvalidRequest(
                "Writer lesson named an event outside this chat".into(),
            ));
        }
    }
    Ok(())
}

fn finish_terminal(
    tx: &rusqlite::Transaction<'_>,
    job_id: &str,
    trajectory_id: &str,
    fingerprint: &str,
    result: &Value,
    now: i64,
) -> Result<(), MemoryProtocolError> {
    let event_count: i64 = tx
        .query_row(
            "SELECT COUNT(*) FROM trajectory_events WHERE trajectory_id = ?1 AND is_active = 1",
            [trajectory_id],
            |row| row.get(0),
        )
        .map_err(internal)?;
    tx.execute(
        "UPDATE trajectories SET judged_fingerprint = NULLIF(?1, ''), judged_event_count = ?2,
                judged_at = ?3, judgement_json = ?4,
                processing_hold = NULL, processing_hold_code = NULL, processing_hold_at = NULL
          WHERE id = ?5",
        params![
            fingerprint,
            event_count,
            now,
            result.to_string(),
            trajectory_id
        ],
    )
    .map_err(internal)?;
    tx.execute(
        "UPDATE sync_queue SET stage = 'l5', result_json = ?1, status = 'complete',
                lease_owner = NULL, lease_expiry = NULL, updated_at = ?2 WHERE id = ?3",
        params![result.to_string(), now, job_id],
    )
    .map_err(internal)?;
    tx.execute(
        "DELETE FROM curation_checkpoints WHERE job_id = ?1",
        [job_id],
    )
    .map_err(internal)?;
    crate::queue::lifecycle::prune_curation_terminal_jobs(tx, 100)?;
    Ok(())
}

fn internal(error: impl ToString) -> MemoryProtocolError {
    MemoryProtocolError::Internal(error.to_string())
}
