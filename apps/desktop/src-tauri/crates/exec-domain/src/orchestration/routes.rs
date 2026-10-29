use crate::cloud_api::orchestration::Role;
use crate::store::orchestration::MutationCapability;

pub use super::brief::{
    assemble_opening_message, render_dependency_inputs, worker_brief, BriefIdentity, BriefKind,
    IsolationMode, MutationMode, OpeningSections, RoleProvenance,
};

/// One resolved place in a role's route Exec can run as a terminal worker.
#[derive(Debug, Clone)]
pub struct TerminalCandidate {
    pub position: i64,
    pub harness_id: String,
}

/// The Terminal candidates of a role, in preference order, at or after a start
/// position. Managed candidates are skipped here; a terminal-first delegation
/// only ever falls through to another terminal agent, so its worker is always
/// launched as a supervised PTY the control plane can settle on real exit.
pub fn terminal_route(role: &Role, from_position: i64) -> Vec<TerminalCandidate> {
    role.candidates
        .iter()
        .filter(|candidate| candidate.interface_mode == "terminal")
        .filter(|candidate| candidate.position >= from_position)
        .map(|candidate| TerminalCandidate {
            position: candidate.position,
            harness_id: candidate.harness_id.clone(),
        })
        .collect()
}

/// The mutation capability a role carries, as the local admission enum.
pub fn role_mutation(role: &Role) -> MutationCapability {
    MutationCapability::parse(&role.mutation_capability)
}

/// The message a worker is started with: its role instructions, then the task.
pub fn worker_opening_message(instructions: &str, task: &str) -> String {
    let instructions = instructions.trim();
    if instructions.is_empty() {
        return task.to_string();
    }
    format!("{instructions}\n\n---\n\nYour task:\n\n{task}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_opening_message_carries_the_role_then_the_task() {
        let message = worker_opening_message("You are an Investigator.", "Do X.");
        assert!(message.starts_with("You are an Investigator."));
        assert!(message.trim_end().ends_with("Do X."));
    }

    #[test]
    fn a_worker_without_role_instructions_receives_only_the_task() {
        assert_eq!(worker_opening_message("  ", "Do X."), "Do X.");
    }
}
