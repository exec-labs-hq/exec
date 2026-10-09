//! Status actions preserve an existing body's bytes without validating it as a new draft.
use exec_memory_protocol::{
    Actor, AgentDecision, CheckedWrite, DecisionAction, IntakeStep, MemoryProtocolError,
    MemoryStatus, RememberOutcome, Via,
};
use rusqlite::Connection;
pub(super) fn apply(
    conn: &Connection,
    decision: &AgentDecision,
    actor: &Actor,
    via: Via,
    context: Option<&CheckedWrite>,
    hash: &str,
) -> Result<IntakeStep, MemoryProtocolError> {
    if context
        .and_then(|context| context.read_ref.as_ref())
        .is_none()
    {
        let Some(id) = decision.target_id.as_deref() else {
            return Ok(super::needs_decision(&[]));
        };
        let checkout = context.and_then(|context| context.checkout.as_ref());
        let current = match crate::db::queries_memory::get_scoped(
            conn,
            id,
            checkout.map(|checkout| checkout.project_id.as_str()),
            checkout,
        ) {
            Ok(current) => current,
            Err(MemoryProtocolError::NotFound(_)) => return Ok(super::needs_decision(&[])),
            Err(error) => return Err(error),
        };
        return Ok(super::needs_decision(&super::similar::cards(&[current])));
    }
    let Some(context) = context else {
        return Ok(super::needs_decision(&[]));
    };
    let Some(reference) = context.read_ref.as_ref() else {
        return Ok(super::needs_decision(&[]));
    };
    let (store, lane, read) = crate::db::note_access::pinned(conn, reference)?;
    if decision.target_id.as_deref() != Some(&read.note.id) {
        return Err(MemoryProtocolError::Unauthorized(
            "The memory reference names another note".into(),
        ));
    }
    if let Some(checkout) = &context.checkout {
        let permitted = crate::db::note_access::checkout_lane(&store, checkout)?;
        if lane.scope() == crate::notes::NoteScope::Project && lane.path() != permitted.path() {
            return Err(MemoryProtocolError::Unauthorized(
                "Memory is outside the bound project".into(),
            ));
        }
    }
    if context.dry_run {
        let record = crate::db::note_access::record(
            conn,
            &read,
            crate::db::write_operation_model::lane_context(&lane)?.map(|c| c.project_id),
        )?;
        return Ok(super::needs_decision(&super::similar::cards(&[record])));
    }
    let status = if decision.action == DecisionAction::Archive {
        MemoryStatus::Archived
    } else {
        MemoryStatus::Active
    };
    let memory = crate::db::queries_memory_state::set_checked_operation_with_hash(
        conn,
        &read.note.id,
        Some(reference),
        status,
        actor,
        via,
        Some(&context.operation_id),
        Some(hash),
    )?;
    Ok(super::done(if status == MemoryStatus::Archived {
        RememberOutcome::Archived { memory }
    } else {
        RememberOutcome::Restored { memory }
    }))
}
