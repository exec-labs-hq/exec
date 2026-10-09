//! Revision-aware relation classifier steps for direct memory intake.

use rusqlite::Connection;
use serde_json::json;

use exec_memory_protocol::errors::MemoryProtocolError;
use exec_memory_protocol::{JudgeAnswers, JudgeRequest, MemoryStatus};

use crate::fingerprint::{canonical_json, sha256_hex};
use crate::judge::{cache, gates::Gates, rubrics};

use super::decide;
use super::similar;
use super::state::{PendingIntake, PendingStage};
use super::{cache_context, continue_pending, needs_decision};

pub(super) fn request_step(
    conn: &mut Connection,
    mut pending: PendingIntake,
    target_id: String,
    expected_revision: u32,
    rerun_after_change: bool,
    gates: &Gates,
) -> Result<exec_memory_protocol::IntakeStep, MemoryProtocolError> {
    if !gates.classifier_open() {
        return Ok(needs_decision(&pending.suspects));
    }
    let current = pinned_target(conn, &pending, &target_id)?;
    if current.status != MemoryStatus::Active {
        return Ok(needs_decision(&pending.suspects));
    }
    if current.revision != expected_revision {
        if rerun_after_change {
            return Ok(needs_decision(&pending.suspects));
        }
        return request_step(conn, pending, target_id, current.revision, true, gates);
    }
    let Some(existing) = similar::cards(&[current]).pop() else {
        return Ok(needs_decision(&pending.suspects));
    };
    let model = pending.cache.resolved_model.clone();
    let request = revisioned_request(&pending.draft, &existing, expected_revision, &model);
    pending.stage = PendingStage::Relation {
        target_id,
        expected_revision,
        rerun_after_change,
    };
    pending.cache = cache_context(&request, &model);
    if let Some(answer) = cache::get(conn, &request)? {
        return continue_pending(conn, pending, Ok(answer), true, gates);
    }
    let Some(state) = pending.clone().into_step_state() else {
        return Ok(needs_decision(&pending.suspects));
    };
    crate::judge::budget::record_call(conn)?;
    Ok(exec_memory_protocol::IntakeStep::NeedsJudge { state, request })
}

#[allow(clippy::too_many_arguments)]
pub(super) fn finish(
    conn: &mut Connection,
    pending: PendingIntake,
    answers: JudgeAnswers,
    target_id: String,
    expected_revision: u32,
    rerun_after_change: bool,
    gates: &Gates,
) -> Result<exec_memory_protocol::IntakeStep, MemoryProtocolError> {
    let current = pinned_target(conn, &pending, &target_id)?;
    if current.status == MemoryStatus::Active && current.revision != expected_revision {
        if rerun_after_change {
            return Ok(needs_decision(&pending.suspects));
        }
        return request_step(conn, pending, target_id, current.revision, true, gates);
    }
    decide::relation(
        conn,
        &pending.draft,
        &answers,
        &target_id,
        &pending.suspects,
        &pending.actor,
        pending.via,
        pending.context.as_ref(),
        pending.request_hash.as_deref(),
    )
    .map(super::done)
}

fn revisioned_request(
    draft: &exec_memory_protocol::MemoryDraft,
    existing: &exec_memory_protocol::SimilarMemory,
    revision: u32,
    model: &str,
) -> JudgeRequest {
    let mut request = rubrics::relation(draft, existing, model);
    let Some(state) = request.state.as_object_mut() else {
        return request;
    };
    state.insert("existing_revision".into(), json!(revision));
    let questions = serde_json::to_value(&request.questions).unwrap_or_default();
    request.cache_key = sha256_hex(&[
        &request.rubric_id,
        &request.rubric_hash,
        model,
        &canonical_json(&request.state),
        &canonical_json(&questions),
    ]);
    request
}

fn pinned_target(
    conn: &Connection,
    pending: &PendingIntake,
    id: &str,
) -> Result<exec_memory_protocol::MemoryRecord, MemoryProtocolError> {
    let reference = pending
        .suspects
        .iter()
        .find(|s| s.id == id)
        .and_then(|s| s.read_ref.as_ref())
        .ok_or_else(|| {
            MemoryProtocolError::Conflict("Read the memory before continuing this decision".into())
        })?;
    let (_, _, read) = crate::db::note_access::pinned(conn, reference)?;
    crate::db::note_access::record(conn, &read, pending.draft.scope_id.clone())
}
