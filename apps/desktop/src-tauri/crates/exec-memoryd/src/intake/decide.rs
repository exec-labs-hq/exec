//! Interpretation of classifier answers for direct memory intake.

use std::cmp::Ordering;
use std::collections::BTreeMap;

use rusqlite::Connection;

use exec_memory_protocol::draft::LABELS_MAX;
use exec_memory_protocol::{
    Actor, AgentDecision, Answer, DecisionAction, JudgeAnswers, MemoryDraft, MemoryStatus,
    RefusedReason, RememberOutcome, SimilarMemory, Via,
};

use crate::db::queries_memory::insert_memory;
use crate::db::queries_memory_intake::{block_archived_memory, confirm_memory};
use crate::db::queries_memory_state::read_memory;
use crate::judge::thresholds::{
    MATCH_ACTIVE_MIN, MATCH_ARCHIVED_MIN, MATCH_MARGIN_MIN, RELATION_MIN, SENSITIVE_BLOCK,
};

use super::apply::apply_decision;
use super::similar;

pub(super) enum IntakeDecision {
    Done(Box<RememberOutcome>),
    Relation {
        target_id: String,
        expected_revision: u32,
    },
}

pub(super) struct IntakeContext<'a> {
    pub suspects: &'a [SimilarMemory],
    pub revisions: &'a BTreeMap<String, u32>,
    pub known_labels: &'a [String],
}

pub(super) fn intake(
    conn: &mut Connection,
    draft: &MemoryDraft,
    answer: &JudgeAnswers,
    context: IntakeContext<'_>,
    actor: &Actor,
    via: Via,
) -> Result<IntakeDecision, exec_memory_protocol::MemoryProtocolError> {
    if probability(answer.answers.get("sensitive").and_then(|value| value.noul))
        .is_some_and(|value| value >= SENSITIVE_BLOCK)
    {
        return Ok(IntakeDecision::Done(Box::new(RememberOutcome::Refused {
            reason: RefusedReason::Sensitive,
        })));
    }

    let labeled = apply_label(
        draft.clone(),
        answer.answers.get("label"),
        context.known_labels,
    );
    let Some(match_answer) = answer.answers.get("match") else {
        return fallback(context.suspects);
    };
    let Some(target_id) = match_answer.choice.as_deref() else {
        return fallback(context.suspects);
    };
    if target_id == "none" {
        return create(conn, &labeled, actor, via)
            .map(|outcome| IntakeDecision::Done(Box::new(outcome)));
    }
    let Some(target) = context
        .suspects
        .iter()
        .find(|suspect| suspect.id == target_id)
    else {
        return fallback(context.suspects);
    };
    let Some(confidence) = choice_confidence(match_answer, target_id) else {
        return fallback(context.suspects);
    };

    if target.status == MemoryStatus::Archived && confidence >= MATCH_ARCHIVED_MIN {
        let current = read_memory(conn, &target.id)?;
        if current.status == MemoryStatus::Archived {
            let blocked = block_archived_memory(conn, &current.id, actor, via)?;
            return Ok(IntakeDecision::Done(Box::new(
                RememberOutcome::BlockedArchived {
                    memory_id: blocked.id,
                    archived_at: blocked.archived_at.unwrap_or(blocked.updated_at),
                },
            )));
        }
        return fallback(context.suspects);
    }
    if target.status != MemoryStatus::Active
        || confidence < MATCH_ACTIVE_MIN
        || choice_margin(match_answer, target_id) < MATCH_MARGIN_MIN
    {
        return fallback(context.suspects);
    }
    let Some(expected_revision) = context.revisions.get(target_id).copied() else {
        return fallback(context.suspects);
    };
    let _ = labeled;
    Ok(IntakeDecision::Relation {
        target_id: target.id.clone(),
        expected_revision,
    })
}

pub(super) fn relation(
    conn: &mut Connection,
    draft: &MemoryDraft,
    answer: &JudgeAnswers,
    target_id: &str,
    suspects: &[SimilarMemory],
    actor: &Actor,
    via: Via,
) -> Result<RememberOutcome, exec_memory_protocol::MemoryProtocolError> {
    let Some(relation) = answer.answers.get("relation") else {
        return Ok(needs_decision(suspects));
    };
    let Some(choice) = relation.choice.as_deref() else {
        return Ok(needs_decision(suspects));
    };
    if choice_confidence(relation, choice).is_none_or(|value| value < RELATION_MIN) {
        return Ok(needs_decision(suspects));
    }

    let current = read_memory(conn, target_id)?;
    if current.status == MemoryStatus::Archived {
        let blocked = block_archived_memory(conn, &current.id, actor, via)?;
        return Ok(RememberOutcome::BlockedArchived {
            memory_id: blocked.id,
            archived_at: blocked.archived_at.unwrap_or(blocked.updated_at),
        });
    }
    if current.status != MemoryStatus::Active {
        return Ok(needs_decision(suspects));
    }

    match choice {
        "same" => {
            confirm_memory(conn, &current.id, actor, via)?;
            Ok(RememberOutcome::Confirmed {
                memory_id: current.id,
            })
        }
        "adds_detail" => apply_decision(
            conn,
            draft,
            &AgentDecision {
                action: DecisionAction::Append,
                target_id: Some(current.id.clone()),
            },
            &[current],
            actor,
            via,
        ),
        "replaces" => Ok(needs_decision(suspects)),
        "unrelated" => create(conn, draft, actor, via),
        _ => Ok(needs_decision(suspects)),
    }
}

fn create(
    conn: &mut Connection,
    draft: &MemoryDraft,
    actor: &Actor,
    via: Via,
) -> Result<RememberOutcome, exec_memory_protocol::MemoryProtocolError> {
    match insert_memory(conn, draft, actor, via, None) {
        Ok(memory) => Ok(RememberOutcome::Created { memory }),
        Err(exec_memory_protocol::MemoryProtocolError::InvalidRequest(message))
            if message.contains("same content") =>
        {
            let Some(exact) = similar::exact_memory(conn, draft)? else {
                return Err(exec_memory_protocol::MemoryProtocolError::InvalidRequest(
                    message,
                ));
            };
            match exact.status {
                MemoryStatus::Active => {
                    confirm_memory(conn, &exact.id, actor, via)?;
                    Ok(RememberOutcome::Confirmed {
                        memory_id: exact.id,
                    })
                }
                MemoryStatus::Archived => {
                    let blocked = block_archived_memory(conn, &exact.id, actor, via)?;
                    Ok(RememberOutcome::BlockedArchived {
                        memory_id: blocked.id,
                        archived_at: blocked.archived_at.unwrap_or(blocked.updated_at),
                    })
                }
                MemoryStatus::Superseded => {
                    Err(exec_memory_protocol::MemoryProtocolError::Internal(
                        "exact-memory lookup returned a superseded memory".into(),
                    ))
                }
            }
        }
        Err(error) => Err(error),
    }
}

fn fallback(
    suspects: &[SimilarMemory],
) -> Result<IntakeDecision, exec_memory_protocol::MemoryProtocolError> {
    Ok(IntakeDecision::Done(Box::new(needs_decision(suspects))))
}

fn needs_decision(suspects: &[SimilarMemory]) -> RememberOutcome {
    RememberOutcome::NeedsDecision {
        similar: suspects.iter().take(5).cloned().collect(),
    }
}

fn apply_label(
    mut draft: MemoryDraft,
    answer: Option<&Answer>,
    known_labels: &[String],
) -> MemoryDraft {
    let Some(label) = answer.and_then(|answer| answer.choice.as_deref()) else {
        return draft;
    };
    if label != "new" && known_labels.iter().any(|known| known == label) {
        draft.labels.push(label.to_string());
        draft.labels.sort();
        draft.labels.dedup();
        draft.labels.truncate(LABELS_MAX);
    }
    draft
}

fn probability(value: Option<f64>) -> Option<f64> {
    value.filter(|value| value.is_finite() && (0.0..=1.0).contains(value))
}

fn choice_confidence(answer: &Answer, choice: &str) -> Option<f64> {
    answer
        .probabilities
        .get(choice)
        .copied()
        .and_then(|value| probability(Some(value)))
        .or_else(|| probability(answer.confidence))
}

fn choice_margin(answer: &Answer, chosen: &str) -> f64 {
    let Some(chosen_probability) = choice_confidence(answer, chosen) else {
        return 0.0;
    };
    let runner_up = answer
        .probabilities
        .iter()
        .filter(|(label, _)| label.as_str() != chosen)
        .filter_map(|(_, value)| probability(Some(*value)))
        .max_by(|left, right| left.partial_cmp(right).unwrap_or(Ordering::Equal))
        .unwrap_or(0.0);
    chosen_probability - runner_up
}
