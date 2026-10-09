//! The direct-write intake state machine. memoryd constructs and interprets
//! classifier work but never performs network I/O itself.
mod apply;
pub mod checked;
mod checked_status;
mod completed;
mod decide;
mod guard;
mod merge;
mod relation;
pub(crate) mod scan;
mod similar;
mod state;

use rusqlite::Connection;

use exec_memory_protocol::errors::MemoryProtocolError;
use exec_memory_protocol::{
    Actor, AgentDecision, IntakeStep, JudgeAnswers, JudgeError, MemoryDraft, RawDraft,
    RefusedReason, RememberOutcome, StepState, Via,
};

use crate::judge::{budget, cache, gates::Gates, rubrics};

use self::decide::{IntakeContext, IntakeDecision};
use self::state::{CacheContext, PendingIntake, PendingStage};

pub(crate) use self::apply::extension_lines;

#[derive(Debug, Clone, Copy, Default)]
pub struct FakeJudge {
    available: bool,
}

impl FakeJudge {
    pub fn unavailable() -> Self {
        Self { available: false }
    }

    pub fn is_available(self) -> bool {
        self.available
    }
}

pub fn intake_prepare(
    conn: &mut Connection,
    raw: RawDraft,
    actor: &Actor,
    via: Via,
    decision: Option<AgentDecision>,
    judge: FakeJudge,
) -> Result<IntakeStep, MemoryProtocolError> {
    intake_prepare_with_gate(
        conn,
        raw,
        actor,
        via,
        decision,
        judge.is_available().then_some("decide"),
        &Gates::default(),
    )
}

pub fn intake_prepare_with_gate(
    conn: &mut Connection,
    raw: RawDraft,
    actor: &Actor,
    via: Via,
    decision: Option<AgentDecision>,
    judge_model: Option<&str>,
    gates: &Gates,
) -> Result<IntakeStep, MemoryProtocolError> {
    let draft = match guard::tidy_agent_draft(raw) {
        Ok(draft) => draft,
        Err(reason) => return Ok(done_refused(reason)),
    };
    prepare_tidy(
        conn,
        draft,
        actor,
        via,
        decision,
        judge_model,
        gates,
        None,
        None,
    )
}

// Compatibility facade keeps explicit caller, precondition and durable operation inputs.
#[allow(clippy::too_many_arguments)]
fn prepare_tidy(
    conn: &mut Connection,
    draft: MemoryDraft,
    actor: &Actor,
    via: Via,
    decision: Option<AgentDecision>,
    judge_model: Option<&str>,
    gates: &Gates,
    context: Option<exec_memory_protocol::CheckedWrite>,
    request_hash: Option<String>,
) -> Result<IntakeStep, MemoryProtocolError> {
    let checkout = context.as_ref().and_then(|c| c.checkout.as_ref());
    if let Some(explicit) = decision
        .as_ref()
        .filter(|d| d.action != exec_memory_protocol::DecisionAction::New)
    {
        let targets = if let Some(reference) = context.as_ref().and_then(|c| c.read_ref.as_ref()) {
            let (_, lane, read) = crate::db::note_access::pinned(conn, reference)?;
            vec![crate::db::note_access::record(
                conn,
                &read,
                crate::db::write_operation_model::lane_context(&lane)?.map(|c| c.project_id),
            )?]
        } else if let Some(id) = explicit.target_id.as_deref() {
            vec![crate::db::queries_memory::get_scoped(
                conn,
                id,
                draft.scope_id.as_deref(),
                checkout,
            )?]
        } else {
            vec![]
        };
        return apply::apply_decision_checked(
            conn,
            &draft,
            explicit,
            &targets,
            actor,
            via,
            context.as_ref(),
            request_hash.as_deref(),
        )
        .map(done);
    }
    if let Some(exact) = similar::exact_memory_checked(conn, &draft, checkout)? {
        return exact_outcome_checked(
            conn,
            exact,
            actor,
            via,
            context.as_ref(),
            request_hash.as_deref(),
        );
    }

    let suspects = similar::select_suspects_checked(conn, &draft, checkout)?;
    if suspects.is_empty() {
        return create_or_confirm_checked(
            conn,
            &draft,
            actor,
            via,
            context.as_ref(),
            request_hash.as_deref(),
        );
    }
    if let Some(decision) = decision {
        return apply::apply_decision_checked(
            conn,
            &draft,
            &decision,
            &suspects,
            actor,
            via,
            context.as_ref(),
            request_hash.as_deref(),
        )
        .map(done);
    }
    let Some(model) = judge_model.filter(|model| !model.is_empty()) else {
        return Ok(needs_decision(&similar::cards(&suspects)));
    };
    if !gates.classifier_open() {
        return Ok(needs_decision(&similar::cards(&suspects)));
    }
    let known_labels = similar::known_labels_checked(conn, &draft, checkout)?;
    let cards = similar::cards(&suspects);
    let revisions = suspects
        .iter()
        .map(|memory| (memory.id.clone(), memory.revision))
        .collect();
    let Some(request) = rubrics::intake(&draft, &cards, &known_labels, model) else {
        return create_or_confirm_checked(
            conn,
            &draft,
            actor,
            via,
            context.as_ref(),
            request_hash.as_deref(),
        );
    };
    let pending = PendingIntake {
        context,
        request_hash,
        stage: PendingStage::Intake,
        draft,
        actor: actor.clone(),
        via,
        suspects: cards,
        revisions,
        known_labels,
        cache: cache_context(&request, model),
    };
    if let Some(answer) = cache::get(conn, &request)? {
        return continue_pending(conn, pending, Ok(answer), true, gates);
    }
    let Some(state) = pending.clone().into_step_state() else {
        return Ok(needs_decision(&similar::cards(&suspects)));
    };
    budget::record_call(conn)?;
    Ok(IntakeStep::NeedsJudge { state, request })
}

pub fn intake_continue_with_gate(
    conn: &mut Connection,
    state: StepState,
    result: Result<JudgeAnswers, JudgeError>,
    gates: &Gates,
) -> Result<IntakeStep, MemoryProtocolError> {
    let Some(pending) = PendingIntake::from_step_state(state) else {
        return Err(MemoryProtocolError::InvalidRequest(
            "Invalid intake continuation state".into(),
        ));
    };
    continue_pending(conn, pending, result, false, gates)
}

fn continue_pending(
    conn: &mut Connection,
    pending: PendingIntake,
    result: Result<JudgeAnswers, JudgeError>,
    from_cache: bool,
    gates: &Gates,
) -> Result<IntakeStep, MemoryProtocolError> {
    for card in &pending.suspects {
        if let Some(reference) = &card.read_ref {
            if crate::db::note_access::pinned(conn, reference).is_err() {
                return Ok(needs_decision(&pending.suspects));
            }
        }
    }
    let answers = match result {
        Ok(answers) => answers,
        Err(error) => {
            gates.record_failure(&error);
            return Ok(needs_decision(&pending.suspects));
        }
    };
    if !from_cache {
        cache::put(
            conn,
            &pending.cache.cache_key,
            &pending.cache.rubric_id,
            &pending.cache.rubric_hash,
            &pending.cache.resolved_model,
            &answers,
        )?;
        budget::record_cost(conn, answers.cost_usd.as_deref())?;
    }
    gates.record_success();

    match pending.stage.clone() {
        PendingStage::Intake => match decide::intake(
            conn,
            &pending.draft,
            &answers,
            IntakeContext {
                suspects: &pending.suspects,
                revisions: &pending.revisions,
                known_labels: &pending.known_labels,
                write: pending.context.as_ref(),
                request_hash: pending.request_hash.as_deref(),
            },
            &pending.actor,
            pending.via,
        )? {
            IntakeDecision::Done(outcome) => Ok(done(*outcome)),
            IntakeDecision::Relation {
                target_id,
                expected_revision,
            } => relation::request_step(conn, pending, target_id, expected_revision, false, gates),
        },
        PendingStage::Relation {
            target_id,
            expected_revision,
            rerun_after_change,
        } => relation::finish(
            conn,
            pending,
            answers,
            target_id,
            expected_revision,
            rerun_after_change,
            gates,
        ),
    }
}

pub(in crate::intake) fn cache_context(
    request: &exec_memory_protocol::JudgeRequest,
    model: &str,
) -> CacheContext {
    CacheContext {
        cache_key: request.cache_key.clone(),
        rubric_id: request.rubric_id.clone(),
        rubric_hash: request.rubric_hash.clone(),
        resolved_model: model.to_string(),
    }
}

fn exact_outcome_checked(
    conn: &mut Connection,
    exact: exec_memory_protocol::MemoryRecord,
    actor: &Actor,
    via: Via,
    context: Option<&exec_memory_protocol::CheckedWrite>,
    request_hash: Option<&str>,
) -> Result<IntakeStep, MemoryProtocolError> {
    let operation = context
        .map(|c| c.operation_id.clone())
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    let effects = crate::db::write_operations::Effects {
        read_ref: exact.read_ref.clone(),
        request_hash: request_hash.map(str::to_string),
        ..Default::default()
    };
    match exact.status {
        exec_memory_protocol::MemoryStatus::Active => {
            crate::db::queries_memory_intake::audit_memory(
                conn,
                &exact.id,
                exec_memory_protocol::EventAction::Confirmed,
                actor,
                via,
                &operation,
                effects,
            )?;
            Ok(done(RememberOutcome::Confirmed {
                memory_id: exact.id,
            }))
        }
        exec_memory_protocol::MemoryStatus::Archived => {
            let blocked = crate::db::queries_memory_intake::audit_memory(
                conn,
                &exact.id,
                exec_memory_protocol::EventAction::BlockedAttempt,
                actor,
                via,
                &operation,
                effects,
            )?;
            Ok(done(RememberOutcome::BlockedArchived {
                memory_id: blocked.id,
                archived_at: blocked.archived_at.unwrap_or(blocked.updated_at),
            }))
        }
        exec_memory_protocol::MemoryStatus::Superseded => {
            unreachable!("exact query excludes superseded")
        }
    }
}

fn create_or_confirm_checked(
    conn: &mut Connection,
    draft: &MemoryDraft,
    actor: &Actor,
    via: Via,
    context: Option<&exec_memory_protocol::CheckedWrite>,
    request_hash: Option<&str>,
) -> Result<IntakeStep, MemoryProtocolError> {
    match crate::db::queries_memory::create_operation_with_hash(
        conn,
        draft,
        actor,
        via,
        None,
        context.and_then(|c| c.checkout.as_ref()),
        context.map(|c| c.operation_id.as_str()),
        request_hash,
    ) {
        Ok(memory) => Ok(done(RememberOutcome::Created { memory })),
        Err(MemoryProtocolError::InvalidRequest(message)) if message.contains("same content") => {
            let Some(exact) = similar::exact_memory(conn, draft)? else {
                return Err(MemoryProtocolError::InvalidRequest(message));
            };
            exact_outcome_checked(conn, exact, actor, via, context, request_hash)
        }
        Err(error) => Err(error),
    }
}

pub(super) fn needs_decision(similar: &[exec_memory_protocol::SimilarMemory]) -> IntakeStep {
    done(RememberOutcome::NeedsDecision {
        similar: similar.iter().take(5).cloned().collect(),
    })
}

pub(super) fn done(outcome: RememberOutcome) -> IntakeStep {
    IntakeStep::Done { outcome }
}

fn done_refused(reason: RefusedReason) -> IntakeStep {
    done(RememberOutcome::Refused { reason })
}
