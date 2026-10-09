//! Bind intake and continuation to the authenticated checkout and read reference.
use crate::judge::gates::Gates;
use exec_memory_protocol::{
    Actor, AgentDecision, CheckedWrite, IntakeStep, JudgeAnswers, JudgeError, MemoryDraft,
    MemoryProtocolError, RawDraft, RefusedReason, StepState, Via,
};
use rusqlite::Connection;

#[allow(clippy::too_many_arguments)]
pub fn prepare(
    conn: &mut Connection,
    raw: RawDraft,
    actor: &Actor,
    via: Via,
    decision: Option<AgentDecision>,
    model: Option<&str>,
    gates: &Gates,
    context: Option<CheckedWrite>,
) -> Result<IntakeStep, MemoryProtocolError> {
    let request_hash = crate::db::write_operations::request_hash(&(
        "intake", &raw, actor, via, &decision, &context,
    ))?;
    if let Some(context) = &context {
        if !context.dry_run {
            if let Some(done) =
                super::completed::resume(conn, &context.operation_id, &request_hash)?
            {
                return Ok(done);
            }
        }
    }
    if let Some(decision) = decision.as_ref() {
        if decision.action == exec_memory_protocol::DecisionAction::Skip
            && decision.target_id.is_none()
        {
            return Ok(super::done(exec_memory_protocol::RememberOutcome::Skipped));
        }
        if matches!(
            decision.action,
            exec_memory_protocol::DecisionAction::Archive
                | exec_memory_protocol::DecisionAction::Restore
        ) {
            return super::checked_status::apply(
                conn,
                decision,
                actor,
                via,
                context.as_ref(),
                &request_hash,
            );
        }
    }
    let draft = match super::guard::tidy_agent_draft(raw) {
        Ok(draft) => draft,
        Err(reason) => return Ok(super::done_refused(reason)),
    };
    validate(conn, &draft, context.as_ref())?;
    if crate::db::note_access::require_complete(
        conn,
        draft.scope_id.as_deref(),
        context.as_ref().and_then(|c| c.checkout.as_ref()),
        draft.scope_kind == exec_memory_protocol::MemoryScopeKind::UserGlobal,
    )
    .is_err()
    {
        return Ok(super::done_refused(RefusedReason::IncompleteCatalog));
    }
    if context.as_ref().is_some_and(|c| c.dry_run) {
        let suspects = super::similar::select_suspects_checked(
            conn,
            &draft,
            context.as_ref().and_then(|c| c.checkout.as_ref()),
        )?;
        return Ok(super::needs_decision(&super::similar::cards(&suspects)));
    }
    super::prepare_tidy(
        conn,
        draft,
        actor,
        via,
        decision,
        model,
        gates,
        context,
        Some(request_hash),
    )
}
pub fn finish(
    conn: &mut Connection,
    state: StepState,
    result: Result<JudgeAnswers, JudgeError>,
    gates: &Gates,
    context: Option<CheckedWrite>,
) -> Result<IntakeStep, MemoryProtocolError> {
    let pending = super::state::PendingIntake::from_step_state(state).ok_or_else(|| {
        MemoryProtocolError::InvalidRequest("Invalid intake continuation state".into())
    })?;
    if pending.context != context {
        return Err(MemoryProtocolError::Unauthorized(
            "The intake checkout changed".into(),
        ));
    }
    if let (Some(context), Some(hash)) = (&context, &pending.request_hash) {
        if let Some(done) = super::completed::resume(conn, &context.operation_id, hash)? {
            return Ok(done);
        }
    }
    validate(conn, &pending.draft, context.as_ref())?;
    super::continue_pending(conn, pending, result, false, gates)
}
fn validate(
    conn: &Connection,
    draft: &MemoryDraft,
    context: Option<&CheckedWrite>,
) -> Result<(), MemoryProtocolError> {
    if let Some(checkout) = context.and_then(|c| c.checkout.as_ref()) {
        let store = crate::db::note_access::store(conn)?;
        crate::db::note_access::checkout_lane(&store, checkout)?;
        if draft.scope_kind == exec_memory_protocol::MemoryScopeKind::Project
            && draft.scope_id.as_deref() != Some(&checkout.project_id)
        {
            return Err(MemoryProtocolError::Unauthorized(
                "Memory is outside the bound project".into(),
            ));
        }
    }
    Ok(())
}

pub fn conflict(reason: String) -> IntakeStep {
    super::done(exec_memory_protocol::RememberOutcome::Conflict { reason })
}
pub fn failure(error: MemoryProtocolError) -> Result<IntakeStep, MemoryProtocolError> {
    Ok(match error {
        MemoryProtocolError::Conflict(reason)
            if reason.contains("recovery_conflict")
                || reason.contains("recovery conflict")
                || reason.contains("conflict recovery") =>
        {
            super::done_refused(RefusedReason::RecoveryConflict)
        }
        MemoryProtocolError::Conflict(reason) => conflict(reason),
        MemoryProtocolError::UnsupportedOperation(_) => {
            super::done_refused(RefusedReason::UnsupportedFilesystem)
        }
        MemoryProtocolError::StorageQuotaExceeded(_) => {
            super::done_refused(RefusedReason::ResourceLimit)
        }
        MemoryProtocolError::InvalidRequest(reason)
            if reason == crate::db::note_access::NO_PROJECT =>
        {
            super::done_refused(RefusedReason::NoProject)
        }
        error => return Err(error),
    })
}
