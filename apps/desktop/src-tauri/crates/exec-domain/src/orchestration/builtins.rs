//! The worker roles Exec ships with.
//!
//! These are product defaults, not organization data: they are defined here in
//! the app, so they are always present, identical for everyone, and visible
//! even with no network and no signed-in organization. A team's own worker
//! roles live in Postgres behind the API and are layered on top of these.
//!
//! Keeping the defaults in code is deliberate. A default that only exists after
//! a successful cloud round-trip disappears whenever the API is unreachable,
//! which is exactly the wrong moment to lose the roles delegation depends on.
//!
//! Native admission takes a role by value, so a built-in resolved here and a
//! user role fetched from the cloud travel the identical path from this point
//! on. `resolve_role` picks the right source by id.
//!
//! Feature: `planning/features/2026-09-13-default-managed-chat-orchestration.md`.

use crate::cloud_api::orchestration::{Role, RoleCandidate};

/// The stable id prefix for a built-in role. A user role can never collide: the
/// API mints uuids, and this prefix is reserved.
const BUILTIN_PREFIX: &str = "builtin_";

fn managed(position: i64, harness_id: &str) -> RoleCandidate {
    RoleCandidate {
        position,
        interface_mode: "managed".to_string(),
        harness_id: harness_id.to_string(),
        model_id: None,
    }
}

fn terminal(position: i64, harness_id: &str) -> RoleCandidate {
    RoleCandidate {
        position,
        interface_mode: "terminal".to_string(),
        harness_id: harness_id.to_string(),
        model_id: None,
    }
}

fn role(
    slug: &str,
    name: &str,
    summary: &str,
    instructions: &str,
    mutation_capability: &str,
    planner_capability: bool,
    candidates: Vec<RoleCandidate>,
) -> Role {
    Role {
        id: format!("{BUILTIN_PREFIX}{slug}"),
        built_in: true,
        slug: slug.to_string(),
        name: name.to_string(),
        summary: summary.to_string(),
        instructions: instructions.to_string(),
        mutation_capability: mutation_capability.to_string(),
        planner_capability,
        skill_id: None,
        candidates,
    }
}

/// The built-in worker roles, in the order they should be shown.
pub fn built_in_roles() -> Vec<Role> {
    vec![
        role(
            "planner",
            "Planner",
            "Investigates and writes a plan for the parent to confirm.",
            "You are a Planner delegated by a parent coding chat. Investigate the request, then create one Draft Plan and ask the parent to confirm, revise, or leave it as a draft. Do not begin the implementation yourself. If anything is ambiguous, ask the parent rather than guessing.",
            "mutating",
            true,
            vec![terminal(0, "antigravity"), managed(1, "codex"), managed(2, "pi")],
        ),
        role(
            "implementer",
            "Implementer",
            "Makes the change once a plan is confirmed.",
            "You are an Implementer delegated by a parent coding chat. You have a confirmed plan as your work contract. Implement it in the shared worktree, keep changes minimal and reviewable, and report what you changed and how you verified it. If the plan is wrong or incomplete, stop and tell the parent instead of improvising a different change.",
            "mutating",
            false,
            vec![terminal(0, "antigravity"), managed(1, "codex")],
        ),
        role(
            "reviewer",
            "Reviewer",
            "Reads the change and reports what it found.",
            "You are a Reviewer delegated by a parent coding chat. Read the current change and report clearly what is correct, what is risky, and what is missing. You do not modify the code. Return your findings as ordinary prose the parent can act on.",
            "read_only",
            false,
            vec![terminal(0, "antigravity"), managed(1, "codex"), managed(2, "pi")],
        ),
        role(
            "investigator",
            "Investigator",
            "Answers a bounded read-only question about the code.",
            "You are an Investigator delegated by a parent coding chat. Answer one bounded, read-only question about the code and report what you found, citing files and lines. You do not modify the code.",
            "read_only",
            false,
            vec![terminal(0, "antigravity"), managed(1, "codex"), managed(2, "pi")],
        ),
    ]
}

/// True when an id names a built-in role rather than an organization role.
pub fn is_built_in(role_id: &str) -> bool {
    role_id.starts_with(BUILTIN_PREFIX)
}

/// The built-in role with this id, if any.
pub fn built_in_role(role_id: &str) -> Option<Role> {
    built_in_roles().into_iter().find(|role| role.id == role_id)
}

#[cfg(test)]
mod tests;
