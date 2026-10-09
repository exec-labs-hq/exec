//! One revision 2 MCP remember envelope for both old and expanded arguments.

use exec_mcp_protocol::tool::{ToolOutcome, ToolOutput};
use exec_memory_protocol::{MemoryRecord, RefusedReason, RememberOutcome};
use serde_json::{json, Value};

pub(super) fn successful_write(outcome: &RememberOutcome) -> bool {
    matches!(
        outcome,
        RememberOutcome::Created { .. }
            | RememberOutcome::Extended { .. }
            | RememberOutcome::Replaced { .. }
            | RememberOutcome::Archived { .. }
            | RememberOutcome::Restored { .. }
    )
}

pub(super) fn remember_output(outcome: RememberOutcome) -> ToolOutcome {
    let value = match outcome {
        RememberOutcome::Created { memory } => saved("saved", memory),
        RememberOutcome::Extended { memory, .. } => saved("appended", memory),
        RememberOutcome::Replaced { new_memory, .. } => saved("replaced", new_memory),
        RememberOutcome::Archived { memory } => saved("archived", memory),
        RememberOutcome::Restored { memory } => saved("restored", memory),
        RememberOutcome::Confirmed { memory_id } => json!({"outcome":"skipped","id":memory_id}),
        RememberOutcome::Skipped => json!({"outcome":"skipped"}),
        RememberOutcome::Conflict { reason } => {
            json!({"outcome":"conflict","conflict_reason":reason})
        }
        RememberOutcome::BlockedArchived { memory_id, .. } => {
            json!({"outcome":"refused","refused_reason":"archived_match","id":memory_id})
        }
        RememberOutcome::NeedsDecision { similar } => {
            json!({"outcome":"needs_decision","similar":similar})
        }
        RememberOutcome::Refused { reason } => {
            let reason = match reason {
                RefusedReason::Sensitive => "secret_detected",
                RefusedReason::InvalidForm(_) => "invalid",
                RefusedReason::SessionCap => "session_cap",
                RefusedReason::Unavailable => "unavailable",
                RefusedReason::NoProject => "no_project",
                RefusedReason::IncompleteCatalog => "incomplete_catalog",
                RefusedReason::RecoveryConflict => "recovery_conflict",
                RefusedReason::UnsupportedFilesystem => "unsupported_filesystem",
                RefusedReason::ResourceLimit => "resource_limit",
            };
            json!({"outcome":"refused","refused_reason":reason})
        }
    };
    Ok(ToolOutput::from(value))
}

fn saved(outcome: &str, memory: MemoryRecord) -> Value {
    let mut value = json!({"outcome":outcome,"id":memory.id,"revision":memory.revision,
        "path":memory.path,"scope":if memory.scope_kind == exec_memory_protocol::MemoryScopeKind::Project { "project" } else { "personal" }});
    if let Some(reference) = memory.read_ref {
        value["read_token"] = json!(reference.read_token);
        value["content_hash"] = json!(reference.content_hash);
    }
    value
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn conflicts_and_missing_preconditions_have_uniform_envelopes() {
        let conflict = remember_output(RememberOutcome::Conflict {
            reason: "stale_digest".into(),
        })
        .unwrap();
        assert_eq!(
            conflict.value,
            json!({"outcome":"conflict","conflict_reason":"stale_digest"})
        );
        assert_eq!(
            remember_output(RememberOutcome::NeedsDecision { similar: vec![] })
                .unwrap()
                .value["outcome"],
            "needs_decision"
        );
        assert!(!successful_write(&RememberOutcome::Skipped));
    }
}
