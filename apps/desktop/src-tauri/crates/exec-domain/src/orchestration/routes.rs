use crate::cloud_api::orchestration::Role;
use crate::store::orchestration::MutationCapability;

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

/// The message a worker is started with: its skill (when it references one),
/// then its role instructions, then its task.
///
/// This is the per-session instruction bundle. The Harness Host seam passes the
/// user's text through byte for byte with no prompt assembly, so the only honest
/// place to deliver a worker's role is the first message it receives. A globally
/// published skill file is the same text as discovery; this is the copy the
/// worker is guaranteed to see.
pub fn worker_opening_message(instructions: &str, skill_body: Option<&str>, task: &str) -> String {
    let mut sections: Vec<String> = Vec::new();
    if let Some(body) = skill_body {
        let trimmed = body.trim();
        if !trimmed.is_empty() {
            sections.push(trimmed.to_string());
        }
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
