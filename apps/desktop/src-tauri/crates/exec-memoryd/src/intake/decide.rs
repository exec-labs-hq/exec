//! Interpretation of classifier answers for direct memory intake.

use std::cmp::Ordering;
use std::collections::BTreeMap;

use rusqlite::Connection;

use exec_memory_protocol::draft::LABELS_MAX;
use exec_memory_protocol::{
    Actor, AgentDecision, Answer, DecisionAction, JudgeAnswers, MemoryDraft, MemoryStatus,
    RefusedReason, RememberOutcome, SimilarMemory, Via,
};

use crate::judge::thresholds::{
    MATCH_ACTIVE_MIN, MATCH_ARCHIVED_MIN, MATCH_MARGIN_MIN, RELATION_MIN, SENSITIVE_BLOCK,
};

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
    pub write: Option<&'a exec_memory_protocol::CheckedWrite>,
    pub request_hash: Option<&'a str>,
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
        return create(
            conn,
            &labeled,
            actor,
            via,
            context.write,
            context.request_hash,
        )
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
        let Some(reference) = target.read_ref.as_ref() else {
            return fallback(context.suspects);
        };
        let (_, _, read) = crate::db::note_access::pinned(conn, reference)?;
        let current = crate::db::note_access::record(conn, &read, draft.scope_id.clone())?;
        if current.status == MemoryStatus::Archived {
            let blocked = audit(
                conn,
                &current,
                exec_memory_protocol::EventAction::BlockedAttempt,
                actor,
                via,
                context.write,
                context.request_hash,
            )?;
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

// Compatibility facade keeps explicit caller, precondition and durable operation inputs.
#[allow(clippy::too_many_arguments)]
pub(super) fn relation(
    conn: &mut Connection,
    draft: &MemoryDraft,
    answer: &JudgeAnswers,
    target_id: &str,
    suspects: &[SimilarMemory],
    actor: &Actor,
    via: Via,
    write: Option<&exec_memory_protocol::CheckedWrite>,
    request_hash: Option<&str>,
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

    let Some(reference) = suspects
        .iter()
        .find(|m| m.id == target_id)
        .and_then(|m| m.read_ref.as_ref())
    else {
        return Ok(needs_decision(suspects));
    };
    let (_, _, read) = crate::db::note_access::pinned(conn, reference)?;
    let current = crate::db::note_access::record(conn, &read, draft.scope_id.clone())?;
    if current.status == MemoryStatus::Archived {
        let blocked = audit(
            conn,
            &current,
            exec_memory_protocol::EventAction::BlockedAttempt,
            actor,
            via,
            write,
            request_hash,
        )?;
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
            audit(
                conn,
                &current,
                exec_memory_protocol::EventAction::Confirmed,
                actor,
                via,
                write,
                request_hash,
            )?;
            Ok(RememberOutcome::Confirmed {
                memory_id: current.id,
            })
        }
        "adds_detail" => super::apply::apply_decision_checked(
            conn,
            draft,
            &AgentDecision {
                action: DecisionAction::Append,
                target_id: Some(current.id.clone()),
            },
            &[current],
            actor,
            via,
            write,
            request_hash,
        ),
        "replaces" => Ok(needs_decision(suspects)),
        "unrelated" => create(conn, draft, actor, via, write, request_hash),
        _ => Ok(needs_decision(suspects)),
    }
}

fn create(
    conn: &mut Connection,
    draft: &MemoryDraft,
    actor: &Actor,
    via: Via,
    write: Option<&exec_memory_protocol::CheckedWrite>,
    request_hash: Option<&str>,
) -> Result<RememberOutcome, exec_memory_protocol::MemoryProtocolError> {
    match crate::db::queries_memory::create_operation_with_hash(
        conn,
        draft,
        actor,
        via,
        None,
        write.and_then(|c| c.checkout.as_ref()),
        write.map(|c| c.operation_id.as_str()),
        request_hash,
    ) {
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
                    audit(
                        conn,
                        &exact,
                        exec_memory_protocol::EventAction::Confirmed,
                        actor,
                        via,
                        write,
                        request_hash,
                    )?;
                    Ok(RememberOutcome::Confirmed {
                        memory_id: exact.id,
                    })
                }
                MemoryStatus::Archived => {
                    let blocked = audit(
                        conn,
                        &exact,
                        exec_memory_protocol::EventAction::BlockedAttempt,
                        actor,
                        via,
                        write,
                        request_hash,
                    )?;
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

#[allow(clippy::too_many_arguments)]
fn audit(
    conn: &Connection,
    memory: &exec_memory_protocol::MemoryRecord,
    action: exec_memory_protocol::EventAction,
    actor: &Actor,
    via: Via,
    context: Option<&exec_memory_protocol::CheckedWrite>,
    hash: Option<&str>,
) -> Result<exec_memory_protocol::MemoryRecord, exec_memory_protocol::MemoryProtocolError> {
    let operation = context
        .map(|c| c.operation_id.clone())
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    crate::db::queries_memory_intake::audit_memory(
        conn,
        &memory.id,
        action,
        actor,
        via,
        &operation,
        crate::db::write_operations::Effects {
            read_ref: memory.read_ref.clone(),
            request_hash: hash.map(str::to_string),
            ..Default::default()
        },
    )
}
