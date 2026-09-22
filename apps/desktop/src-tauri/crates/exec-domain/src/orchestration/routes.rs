use crate::cloud_api::orchestration::Role;
use crate::orchestration::skills::builtin_protocol_body;
use crate::store::orchestration::{MutationCapability, WorkerRole};

/// One resolved place in a role's route: a Managed candidate Exec can admit.
#[derive(Debug, Clone)]
pub struct ManagedCandidate {
    pub position: i64,
    pub harness_id: String,
    pub model_id: Option<String>,
    pub model_effort: Option<String>,
}

/// The Managed candidates of a role, in preference order, at or after a start
/// position. Terminal candidates are skipped here (see the module note), so the
/// automatic pre-start fallback only ever tries agents Exec can actually run.
pub fn managed_route(role: &Role, from_position: i64) -> Vec<ManagedCandidate> {
    role.candidates
        .iter()
        .filter(|candidate| candidate.interface_mode == "managed")
        .filter(|candidate| candidate.position >= from_position)
        .map(|candidate| ManagedCandidate {
            position: candidate.position,
            harness_id: candidate.harness_id.clone(),
            model_id: candidate.model_id.clone(),
            model_effort: candidate.model_effort.clone(),
        })
        .collect()
}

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

/// The message a worker is started with its role instructions and task.
///
/// `inline_skill_body` is used for a custom protocol or when a worktree cannot
/// safely host the canonical worker skill. Otherwise the compact message points
/// the worker at the managed on-disk copy.
///
/// A configured (organization) skill wins. Otherwise the worker gets the
/// built-in protocol for its tree role, so a personal-mode worker is never
/// launched without the reporting protocol. This is the single defence against
/// the worker that does its work and then never reports.
pub fn effective_skill_body(configured: Option<&str>, tree_role: WorkerRole) -> String {
    match configured {
        Some(body) if !body.trim().is_empty() => body.to_string(),
        _ => builtin_protocol_body(tree_role).to_string(),
    }
}

pub fn worker_opening_message(
    instructions: &str,
    inline_skill_body: Option<&str>,
    task: &str,
) -> String {
    let mut sections: Vec<String> = Vec::new();
    if let Some(body) = inline_skill_body {
        let trimmed = body.trim();
        if !trimmed.is_empty() {
            sections.push(trimmed.to_string());
        }
    } else {
        sections.push(
            "Your reporting skill is installed at .agents/skills/exec-worker/SKILL.md. Read it before reporting progress, asking for help, or finishing.".to_owned(),
        );
    }
    let instructions = instructions.trim();
    if !instructions.is_empty() {
        sections.push(instructions.to_string());
    }
    if sections.is_empty() {
        return task.to_string();
    }
    format!("{}\n\n---\n\nYour task:\n\n{}", sections.join("\n\n"), task)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_personal_worker_still_receives_the_report_protocol() {
        // No configured skill, as in personal (no-organization) mode. The
        // worker must still be told how to report, or it answers in its own
        // chat and the parent waits forever.
        let body = effective_skill_body(None, WorkerRole::Worker);
        assert!(
            body.contains("execctl delegate report"),
            "worker body: {body}"
        );
    }

    #[test]
    fn a_personal_orchestrator_receives_the_delegation_protocol() {
        let body = effective_skill_body(None, WorkerRole::Orchestrator);
        assert!(
            body.contains("execctl delegate start"),
            "orchestrator body: {body}"
        );
    }

    #[test]
    fn a_configured_skill_wins_over_the_built_in_default() {
        let body = effective_skill_body(Some("ORG SKILL BODY"), WorkerRole::Worker);
        assert_eq!(body, "ORG SKILL BODY");
    }

    #[test]
    fn the_opening_message_carries_the_protocol_then_role_then_task() {
        let skill = effective_skill_body(None, WorkerRole::Worker);
        let message = worker_opening_message("You are an Investigator.", Some(&skill), "Do X.");
        assert!(message.contains("execctl delegate report"));
        assert!(message.contains("You are an Investigator."));
        assert!(message.trim_end().ends_with("Do X."));
    }

    #[test]
    fn the_opening_message_is_compact_when_the_worker_skill_is_on_disk() {
        let message = worker_opening_message("You are an Investigator.", None, "Do X.");
        assert!(message.contains(".agents/skills/exec-worker/SKILL.md"));
        assert!(message.len() < 300, "message was {} bytes", message.len());
        assert!(!message.contains("execctl delegate report"));
    }
}
