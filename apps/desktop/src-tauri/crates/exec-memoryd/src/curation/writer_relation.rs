//! Resolve writer-requested memory relations within the lesson's scope.

use exec_memory_protocol::{
    errors::MemoryProtocolError, CandidateRelation, DecisionAction, DraftedLesson, MemoryDraft,
    MemoryScopeKind,
};
use rusqlite::{OptionalExtension, Transaction};

pub(super) fn candidate_relation(
    tx: &Transaction<'_>,
    draft: &MemoryDraft,
    lesson: &DraftedLesson,
) -> Result<(CandidateRelation, Option<String>), MemoryProtocolError> {
    let Some(decision) = &lesson.decision else {
        return Ok((CandidateRelation::New, None));
    };
    let relation = match decision.action {
        DecisionAction::New => return Ok((CandidateRelation::New, None)),
        DecisionAction::Append => CandidateRelation::AddsDetail,
        DecisionAction::Replace => CandidateRelation::Replaces,
        DecisionAction::Skip => return Ok((CandidateRelation::New, None)),
    };
    let target_id = decision.target_id.as_deref().ok_or_else(|| {
        MemoryProtocolError::InvalidRequest("Writer relation needs a target memory".into())
    })?;
    let target = tx
        .query_row(
            "SELECT scope_kind, scope_id FROM memories WHERE id = ?1",
            [target_id],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, Option<String>>(1)?)),
        )
        .optional()
        .map_err(internal)?
        .ok_or_else(|| MemoryProtocolError::NotFound(format!("Memory {target_id} not found")))?;
    if target.0 != scope_kind_name(draft.scope_kind) || !same_scope_id(draft, target.1.as_deref()) {
        return Err(MemoryProtocolError::InvalidRequest(
            "Writer target must be in the lesson scope".into(),
        ));
    }
    Ok((relation, Some(target_id.to_owned())))
}

pub(super) fn canonical_scope(draft: &MemoryDraft) -> Option<String> {
    (draft.scope_kind == MemoryScopeKind::Project)
        .then(|| {
            draft
                .scope_id
                .as_deref()
                .and_then(crate::scope::resolve_memory_scope)
        })
        .flatten()
        .or_else(|| draft.scope_id.clone())
}

fn same_scope_id(draft: &MemoryDraft, target_scope_id: Option<&str>) -> bool {
    if draft.scope_kind == MemoryScopeKind::UserGlobal {
        return true;
    }
    let draft_scope = canonical_scope(draft);
    let target_scope = target_scope_id
        .and_then(crate::scope::resolve_memory_scope)
        .or_else(|| target_scope_id.map(str::to_owned));
    draft_scope == target_scope
}

pub(super) fn scope_kind_name(scope_kind: MemoryScopeKind) -> &'static str {
    match scope_kind {
        MemoryScopeKind::Project => "project",
        MemoryScopeKind::UserGlobal => "user_global",
    }
}

pub(super) fn relation_name(relation: CandidateRelation) -> &'static str {
    match relation {
        CandidateRelation::New => "new",
        CandidateRelation::AddsDetail => "adds_detail",
        CandidateRelation::Replaces => "replaces",
        CandidateRelation::PossibleDuplicate => "possible_duplicate",
    }
}

fn internal(error: impl ToString) -> MemoryProtocolError {
    MemoryProtocolError::Internal(error.to_string())
}
