//! Candidate approval and relation application for the review queue.

use chrono::Utc;
use exec_memory_protocol::{
    errors::MemoryProtocolError, Actor, CandidateRelation, CandidateStatus, MemoryDraft,
    MemoryRecord, MemoryScopeKind, MemoryStatus, RawDraft, Via,
};
use rusqlite::{params, Connection, Transaction, TransactionBehavior};

use crate::db::{
    candidate_encoding::enum_name,
    queries_memory::{get_memory, insert_memory_in_transaction},
    queries_memory_intake::{
        confirm_memory_in_transaction, extend_memory_in_transaction, replace_memory_in_transaction,
    },
};

use super::{get_candidate, internal};

/// Person-supplied edits and relation resolution for a pending candidate.
#[derive(Default)]
pub struct CandidateApproval<'a> {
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
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(internal)?;
    let candidate = get_candidate(&tx, candidate_id)?;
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
    let memory = apply_candidate_relation(&tx, &draft, &detail, &resolution)?;

    let updated = tx
        .execute(
            "UPDATE memory_candidates
         SET status = 'approved', reviewed_at = ?1, relation = ?2, target_memory_id = ?3
         WHERE id = ?4 AND status = 'pending'",
            params![
                Utc::now().timestamp(),
                enum_name(resolution.relation),
                resolution.target_memory_id,
                candidate_id,
            ],
        )
        .map_err(internal)?;
    if updated != 1 {
        return Err(MemoryProtocolError::InvalidRequest(
            "Only pending candidates can be approved".into(),
        ));
    }
    tx.execute(
        "UPDATE memory_evidence SET memory_id = ?1 WHERE candidate_id = ?2",
        params![memory.id, candidate_id],
    )
    .map_err(internal)?;
    tx.commit().map_err(internal)?;
    Ok(memory)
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
    let relation = relation_override
        .or(candidate.relation)
        .unwrap_or(CandidateRelation::New);
    if relation == CandidateRelation::PossibleDuplicate {
        return Err(MemoryProtocolError::InvalidRequest(
            "Choose whether this possible duplicate is new, adds detail, or replaces the target"
                .into(),
        ));
    }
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
        CandidateRelation::PossibleDuplicate => unreachable!(),
    }
}

fn apply_candidate_relation(
    tx: &Transaction<'_>,
    draft: &MemoryDraft,
    detail: &serde_json::Value,
    resolution: &CandidateResolution,
) -> Result<MemoryRecord, MemoryProtocolError> {
    if resolution.relation == CandidateRelation::New {
        return insert_memory_in_transaction(
            tx,
            draft,
            &Actor::user(),
            Via::ScanReview,
            Some(detail),
        );
    }
    let target_id = resolution.target_memory_id.as_deref().ok_or_else(|| {
        MemoryProtocolError::InvalidRequest(
            "This candidate needs a target memory before it can be approved".into(),
        )
    })?;
    let target = get_memory(tx, target_id, draft.scope_id.as_deref())?;
    if !target_matches_draft_scope(&target, draft) {
        return Err(MemoryProtocolError::InvalidRequest(
            "The selected target must be in the candidate's scope".into(),
        ));
    }
    if target.status == MemoryStatus::Archived {
        return Err(MemoryProtocolError::InvalidRequest(
            "Restore the target memory before approving this candidate".into(),
        ));
    }
    match resolution.relation {
        CandidateRelation::AddsDetail => {
            let (lines, added_lines) =
                crate::intake::extension_lines(&target, draft).map_err(|_| {
                    MemoryProtocolError::InvalidRequest(
                        "This candidate can no longer be applied to its target memory".into(),
                    )
                })?;
            if added_lines.is_empty() {
                confirm_memory_in_transaction(tx, &target.id, &Actor::user(), Via::ScanReview)
            } else {
                extend_memory_in_transaction(
                    tx,
                    &target.id,
                    &lines,
                    &added_lines,
                    &Actor::user(),
                    Via::ScanReview,
                )
            }
        }
        CandidateRelation::Replaces => {
            replace_memory_in_transaction(tx, &target.id, draft, &Actor::user(), Via::ScanReview)
        }
        CandidateRelation::New | CandidateRelation::PossibleDuplicate => unreachable!(),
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
