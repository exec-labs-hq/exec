//! Candidate approval and relation application for the review queue.

use crate::db::{
    note_access,
    queries_memory_intake::{audit_memory, extend_checked, replace_checked},
    write_builders,
    write_operations::{self, Effects},
};
use exec_memory_protocol::{
    errors::MemoryProtocolError, Actor, CandidateRelation, CandidateStatus, MemoryDraft,
    MemoryRecord, MemoryScopeKind, MemoryStatus, NoteReadRef, RawDraft, Via,
};
use rusqlite::Connection;

use super::{get_candidate, internal};

/// Person-supplied edits and relation resolution for a pending candidate.
#[derive(Default)]
pub struct CandidateApproval<'a> {
    pub read_ref: Option<&'a NoteReadRef>,
    pub operation_id: Option<&'a str>,
    pub title: Option<&'a str>,
    pub body: Option<&'a str>,
    pub scope_kind: Option<MemoryScopeKind>,
    pub scope_id: Option<&'a str>,
    pub relation: Option<CandidateRelation>,
    pub target_memory_id: Option<&'a str>,
}

/// Approve a pending candidate: it becomes a memory authored by the person.
/// Empty edits keep the candidate's value while an explicit relation is recorded.
pub fn approve_candidate(
    conn: &mut Connection,
    candidate_id: &str,
    approval: CandidateApproval<'_>,
) -> Result<MemoryRecord, MemoryProtocolError> {
    let operation = approval
        .operation_id
        .map(str::to_string)
        .unwrap_or_else(|| format!("approve:{candidate_id}"));
    let request_hash = write_operations::request_hash(&(
        "approve",
        candidate_id,
        approval.title,
        approval.body,
        approval.scope_kind,
        approval.scope_id,
        approval.relation,
        approval.target_memory_id,
        approval.read_ref,
    ))?;
    if let Some(done) = write_operations::require_request(conn, &operation, &request_hash)? {
        return Ok(done);
    }
    super::ownership::require_unowned(conn, candidate_id)?;
    let candidate = get_candidate(conn, candidate_id)?;
    if candidate.status != CandidateStatus::Pending {
        return Err(MemoryProtocolError::InvalidRequest(
            "Only pending candidates can be approved".into(),
        ));
    }
    let mut edited: Vec<&str> = Vec::new();
    let title = value_or_existing(approval.title, &candidate.title, "title", &mut edited);
    let body = value_or_existing(approval.body, &candidate.body, "body", &mut edited);
    let scope_kind = if let Some(scope_kind) = approval.scope_kind {
        edited.push("scope");
        scope_kind
    } else {
        candidate.scope_kind
    };
    let scope_id = approval.scope_id.or(candidate.scope_id.as_deref());
    let draft = MemoryDraft::tidy(RawDraft {
        title: title.to_string(),
        lines: body.lines().map(str::to_string).collect(),
        labels: candidate.labels.clone(),
        applies_when: candidate.applies_when.clone(),
        refs: candidate.refs.clone(),
        scope_kind,
        scope_id: scope_id.map(str::to_string),
    })
    .map_err(MemoryProtocolError::InvalidRequest)?;
    let detail = serde_json::json!({ "candidate_id": candidate_id, "edited_fields": edited });
    let resolution =
        resolve_candidate_relation(&candidate, approval.relation, approval.target_memory_id)?;
    let effects = Effects {
        read_ref: approval.read_ref.cloned(),
        request_hash: Some(request_hash.clone()),
        candidate_id: Some(candidate_id.into()),
        relation: Some(
            serde_json::to_value(resolution.relation)
                .map_err(internal)?
                .as_str()
                .unwrap_or("new")
                .into(),
        ),
        target_id: resolution.target_memory_id.clone(),
        audit: None,
    };
    apply_candidate_relation(
        conn,
        &draft,
        &detail,
        &resolution,
        approval.read_ref,
        &operation,
        effects,
        &request_hash,
    )
}

fn value_or_existing<'a>(
    proposed: Option<&'a str>,
    existing: &'a str,
    field: &'static str,
    edited: &mut Vec<&'static str>,
) -> &'a str {
    if let Some(value) = proposed.filter(|value| !value.trim().is_empty()) {
        edited.push(field);
        value
    } else {
        existing
    }
}

struct CandidateResolution {
    relation: CandidateRelation,
    target_memory_id: Option<String>,
}

fn resolve_candidate_relation(
    candidate: &exec_memory_protocol::MemoryCandidateRecord,
    relation_override: Option<CandidateRelation>,
    target_override: Option<&str>,
) -> Result<CandidateResolution, MemoryProtocolError> {
    let relation = relation_override.unwrap_or(candidate.relation);
    let target_memory_id = target_override
        .map(str::trim)
        .filter(|id| !id.is_empty())
        .map(str::to_string)
        .or_else(|| candidate.target_memory_id.clone());
    match relation {
        CandidateRelation::New => Ok(CandidateResolution {
            relation,
            target_memory_id: None,
        }),
        CandidateRelation::AddsDetail | CandidateRelation::Replaces => {
            let Some(target_memory_id) = target_memory_id else {
                return Err(MemoryProtocolError::InvalidRequest(
                    "This candidate needs a target memory before it can be approved".into(),
                ));
            };
            Ok(CandidateResolution {
                relation,
                target_memory_id: Some(target_memory_id),
            })
        }
    }
}

// Compatibility facade keeps explicit caller, precondition and durable operation inputs.
#[allow(clippy::too_many_arguments)]
fn apply_candidate_relation(
    conn: &Connection,
    draft: &MemoryDraft,
    _detail: &serde_json::Value,
    resolution: &CandidateResolution,
    reference: Option<&NoteReadRef>,
    operation: &str,
    effects: Effects,
    request_hash: &str,
) -> Result<MemoryRecord, MemoryProtocolError> {
    if resolution.relation == CandidateRelation::New {
        let lane =
            note_access::write_lane(conn, draft.scope_kind, draft.scope_id.as_deref(), None)?;
        note_access::require_complete(
            conn,
            draft.scope_id.as_deref(),
            None,
            draft.scope_kind == MemoryScopeKind::UserGlobal,
        )?;
        let id = format!("mem_{}", uuid::Uuid::new_v4());
        let note = write_builders::new_note(draft, &Actor::user(), Via::ScanReview, &id);
        return write_builders::commit(
            conn,
            operation,
            "approve-new",
            vec![(lane, note, None)],
            effects,
            &id,
            request_hash,
        );
    }
    let target_id = resolution
        .target_memory_id
        .as_deref()
        .ok_or_else(|| MemoryProtocolError::InvalidRequest("Choose a target memory".into()))?;
    let reference = reference.ok_or_else(|| {
        MemoryProtocolError::Conflict(
            "Read the target memory again before approving this candidate".into(),
        )
    })?;
    let (_, lane, read) = note_access::pinned(conn, reference)?;
    if read.note.id != target_id {
        return Err(MemoryProtocolError::Unauthorized(
            "The memory reference names another note".into(),
        ));
    }
    let context = crate::db::write_operation_model::lane_context(&lane)?;
    let target = read
        .note
        .to_record(context.map(|checkout| checkout.project_id));
    if !target_matches_draft_scope(&target, draft) || target.status != MemoryStatus::Active {
        return Err(MemoryProtocolError::InvalidRequest(
            "Choose an active target in the candidate's scope".into(),
        ));
    }
    match resolution.relation {
        CandidateRelation::AddsDetail => {
            let (lines, added) = crate::intake::extension_lines(&target, draft).map_err(|_| {
                MemoryProtocolError::Conflict("The candidate target changed".into())
            })?;
            if added.is_empty() {
                audit_memory(
                    conn,
                    target_id,
                    exec_memory_protocol::EventAction::Confirmed,
                    &Actor::user(),
                    Via::ScanReview,
                    operation,
                    effects,
                )
            } else {
                extend_checked(
                    conn,
                    target_id,
                    &lines,
                    &added,
                    reference,
                    &Actor::user(),
                    Via::ScanReview,
                    operation,
                    effects,
                )
            }
        }
        CandidateRelation::Replaces => replace_checked(
            conn,
            target_id,
            draft,
            reference,
            &Actor::user(),
            Via::ScanReview,
            operation,
            effects,
        ),
        _ => Err(MemoryProtocolError::InvalidRequest(
            "Choose a candidate relation".into(),
        )),
    }
}

fn target_matches_draft_scope(target: &MemoryRecord, draft: &MemoryDraft) -> bool {
    if target.scope_kind != draft.scope_kind {
        return false;
    }
    if draft.scope_kind == MemoryScopeKind::UserGlobal {
        return true;
    }
    let target_scope = target
        .scope_id
        .as_deref()
        .and_then(crate::scope::resolve_memory_scope);
    let draft_scope = draft
        .scope_id
        .as_deref()
        .and_then(crate::scope::resolve_memory_scope);
    target_scope.or(target.scope_id.clone()) == draft_scope.or(draft.scope_id.clone())
}
