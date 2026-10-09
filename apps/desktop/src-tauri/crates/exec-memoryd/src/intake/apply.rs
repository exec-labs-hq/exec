//! Map a caller's explicit decision to one atomic memory change.

use rusqlite::Connection;

use exec_memory_protocol::errors::MemoryProtocolError;
use exec_memory_protocol::{
    Actor, AgentDecision, DecisionAction, MemoryDraft, MemoryRecord, MemoryStatus, RememberOutcome,
    Via,
};

use super::merge::merge_lines;

fn refused(message: impl Into<String>) -> RememberOutcome {
    RememberOutcome::Refused {
        reason: exec_memory_protocol::RefusedReason::InvalidForm(message.into()),
    }
}

fn chosen<'a>(
    decision: &AgentDecision,
    suspects: &'a [MemoryRecord],
) -> Result<&'a MemoryRecord, &'static str> {
    let Some(target_id) = decision.target_id.as_deref() else {
        return Err("Choose a similar memory for this decision");
    };
    suspects
        .iter()
        .find(|memory| memory.id == target_id)
        .ok_or("Choose one of the similar memories returned by this call")
}

/// The same merge and size validation for direct intake and reviewed candidates.
pub(crate) fn extension_lines(
    target: &MemoryRecord,
    draft: &MemoryDraft,
) -> Result<(Vec<String>, Vec<String>), String> {
    let existing: Vec<String> = target.body.lines().map(str::to_string).collect();
    let (lines, added_lines) = merge_lines(&existing, &draft.lines);
    if !added_lines.is_empty() {
        MemoryDraft::tidy(exec_memory_protocol::RawDraft {
            title: target.title.clone(),
            lines: lines.clone(),
            labels: target.labels.clone(),
            applies_when: target.applies_when.clone(),
            refs: target.refs.clone(),
            scope_kind: target.scope_kind,
            scope_id: target.scope_id.clone(),
        })?;
    }
    Ok((lines, added_lines))
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn apply_decision_checked(
    conn: &mut Connection,
    draft: &MemoryDraft,
    decision: &AgentDecision,
    suspects: &[MemoryRecord],
    actor: &Actor,
    via: Via,
    context: Option<&exec_memory_protocol::CheckedWrite>,
    request_hash: Option<&str>,
) -> Result<RememberOutcome, MemoryProtocolError> {
    if decision.action == DecisionAction::Skip && decision.target_id.is_none() {
        return Ok(RememberOutcome::Skipped);
    }
    let operation = context
        .map(|c| c.operation_id.clone())
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    let effects = crate::db::write_operations::Effects {
        read_ref: context.and_then(|c| c.read_ref.clone()),
        request_hash: request_hash.map(str::to_string),
        ..Default::default()
    };
    let reference = context.and_then(|c| c.read_ref.as_ref());
    if decision.action != DecisionAction::New {
        let Some(reference) = reference else {
            return Ok(RememberOutcome::NeedsDecision {
                similar: super::similar::cards(suspects),
            });
        };
        let (_, lane, read) = crate::db::note_access::pinned(conn, reference)?;
        if decision.target_id.as_deref() != Some(&read.note.id) {
            return Err(MemoryProtocolError::Unauthorized(
                "The memory reference names another note".into(),
            ));
        }
        if let Some(checkout) = context.and_then(|c| c.checkout.as_ref()) {
            let store = crate::db::note_access::store(conn)?;
            let permitted = crate::db::note_access::checkout_lane(&store, checkout)?;
            if lane.scope() == crate::notes::NoteScope::Project && lane.path() != permitted.path() {
                return Err(MemoryProtocolError::Unauthorized(
                    "Memory is outside the bound project".into(),
                ));
            }
        }
    }
    match decision.action {
        DecisionAction::Archive | DecisionAction::Restore => {
            let target = match chosen(decision, suspects) {
                Ok(target) => target,
                Err(message) => return Ok(refused(message)),
            };
            let status = if decision.action == DecisionAction::Archive {
                MemoryStatus::Archived
            } else {
                MemoryStatus::Active
            };
            let memory = crate::db::queries_memory_state::set_checked_operation_with_hash(
                conn,
                &target.id,
                reference,
                status,
                actor,
                via,
                Some(&operation),
                request_hash,
            )?;
            Ok(if status == MemoryStatus::Archived {
                RememberOutcome::Archived { memory }
            } else {
                RememberOutcome::Restored { memory }
            })
        }
        DecisionAction::New => {
            let memory = crate::db::queries_memory::create_operation_with_hash(
                conn,
                draft,
                actor,
                via,
                None,
                context.and_then(|c| c.checkout.as_ref()),
                Some(&operation),
                request_hash,
            )?;
            Ok(RememberOutcome::Created { memory })
        }
        DecisionAction::Skip => {
            let target = match chosen(decision, suspects) {
                Ok(target) => target,
                Err(message) => return Ok(refused(message)),
            };
            if target.status != MemoryStatus::Active {
                return Ok(refused("An archived memory cannot be confirmed"));
            }
            crate::db::queries_memory_intake::audit_memory(
                conn,
                &target.id,
                exec_memory_protocol::EventAction::Confirmed,
                actor,
                via,
                &operation,
                effects,
            )?;
            Ok(RememberOutcome::Confirmed {
                memory_id: target.id.clone(),
            })
        }
        DecisionAction::Append => {
            let target = match chosen(decision, suspects) {
                Ok(target) => target,
                Err(message) => return Ok(refused(message)),
            };
            if target.status != MemoryStatus::Active {
                return Ok(refused("An archived memory cannot be extended"));
            }
            let (lines, added_lines) = match extension_lines(target, draft) {
                Ok(lines) => lines,
                Err(message) => return Ok(refused(message)),
            };
            if added_lines.is_empty() {
                crate::db::queries_memory_intake::audit_memory(
                    conn,
                    &target.id,
                    exec_memory_protocol::EventAction::Confirmed,
                    actor,
                    via,
                    &operation,
                    effects,
                )?;
                return Ok(RememberOutcome::Confirmed {
                    memory_id: target.id.clone(),
                });
            }
            let memory = crate::db::queries_memory_intake::extend_checked(
                conn,
                &target.id,
                &lines,
                &added_lines,
                reference.unwrap(),
                actor,
                via,
                &operation,
                effects,
            )?;
            Ok(RememberOutcome::Extended {
                memory,
                added_lines,
            })
        }
        DecisionAction::Replace => {
            let target = match chosen(decision, suspects) {
                Ok(target) => target,
                Err(message) => return Ok(refused(message)),
            };
            if target.status != MemoryStatus::Active {
                return Ok(refused("An archived memory cannot be replaced"));
            }
            let new_memory = crate::db::queries_memory_intake::replace_checked(
                conn,
                &target.id,
                draft,
                reference.unwrap(),
                actor,
                via,
                &operation,
                effects,
            )?;
            Ok(RememberOutcome::Replaced {
                new_memory,
                old_memory_id: target.id.clone(),
            })
        }
    }
}
