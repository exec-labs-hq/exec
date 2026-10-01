//! Map a caller's explicit decision to one atomic memory change.

use rusqlite::Connection;

use exec_memory_protocol::errors::MemoryProtocolError;
use exec_memory_protocol::{
    Actor, AgentDecision, DecisionAction, MemoryDraft, MemoryRecord, MemoryStatus, RememberOutcome,
    Via,
};

use crate::db::queries_memory::insert_memory;
use crate::db::queries_memory_intake::{confirm_memory, extend_memory, replace_memory};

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

pub(crate) fn apply_decision(
    conn: &mut Connection,
    draft: &MemoryDraft,
    decision: &AgentDecision,
    suspects: &[MemoryRecord],
    actor: &Actor,
    via: Via,
) -> Result<RememberOutcome, MemoryProtocolError> {
    match decision.action {
        DecisionAction::New => {
            let memory = insert_memory(conn, draft, actor, via, None)?;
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
            confirm_memory(conn, &target.id, actor, via)?;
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
                confirm_memory(conn, &target.id, actor, via)?;
                return Ok(RememberOutcome::Confirmed {
                    memory_id: target.id.clone(),
                });
            }
            let memory = extend_memory(conn, &target.id, &lines, &added_lines, actor, via)?;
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
            let new_memory = replace_memory(conn, &target.id, draft, actor, via)?;
            Ok(RememberOutcome::Replaced {
                new_memory,
                old_memory_id: target.id.clone(),
            })
        }
    }
}
