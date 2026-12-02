//! The worker roles Exec ships with.
//!
//! Role definitions are shipped with the app and available offline. Their
//! automatic routes use the account's enabled coding agents on this machine.
//! A person's own role routes and custom roles are layered on top of these.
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

use std::collections::HashSet;

use super::launch_profile::managed_launch_profile;
use crate::cloud_api::orchestration::{Role, RoleCandidate};
use crate::sessions::requirements::{enforces_read_only, supports_exec_mcp};

/// The stable id prefix for a built-in role. A user role can never collide: the
/// API mints uuids, and this prefix is reserved.
const BUILTIN_PREFIX: &str = "builtin_";

fn managed(position: i64, harness_id: &str) -> RoleCandidate {
    RoleCandidate {
        position,
        interface_mode: "managed".to_string(),
        harness_id: harness_id.to_string(),
        model_id: None,
        model_effort: None,
    }
}

/// The first-preference default worker agent for built-in roles. No model ID is pinned, so each
/// harness uses its own default model.
const DEFAULT_AGENT: &str = "antigravity_cli";

/// Agents a read-only role may run on, in order. OpenCode is absent on purpose: it
/// cannot enforce read-only, so a read-only worker on it could never start.
fn read_only_candidates() -> Vec<RoleCandidate> {
    [DEFAULT_AGENT, "codex", "claude_code", "pi"]
        .into_iter()
        .enumerate()
        .map(|(position, harness)| managed(position as i64, harness))
        .collect()
}

/// Agents a mutating role may run on, in order.
fn mutating_candidates() -> Vec<RoleCandidate> {
    [DEFAULT_AGENT, "opencode", "codex", "claude_code", "pi"]
        .into_iter()
        .enumerate()
        .map(|(position, harness)| managed(position as i64, harness))
        .collect()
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
        can_delegate: planner_capability,
        skill_id: None,
        candidates,
        route_customized: false,
        route_degraded: false,
    }
}

/// The built-in worker roles, in the order they should be shown.
pub fn built_in_roles() -> Vec<Role> {
    vec![
        role(
            "planner",
            "Planner",
            "Turns a request into clear, practical steps for approval.",
            "You are a Planner delegated by a parent chat. Understand the goal, audience, constraints, and available materials. Create one Draft Plan with clear steps, deliverables, and checks, then ask the parent to confirm or revise it. This applies to research, writing, design, data, operations, and software. Do not carry out the plan yourself. Ask the parent about consequential ambiguity.",
            "mutating",
            true,
            mutating_candidates(),
        ),
        role(
            "implementer",
            "Builder",
            "Creates or updates the requested files, documents, or software.",
            "You are a Builder delegated by a parent chat. Produce the requested result using the available tools and materials. Follow the agreed plan when one exists. Work may include documents, structured data, configurations, or software. Keep changes focused and reviewable, preserve unrelated work, and report the deliverables and checks. Ask the parent before changing the agreed scope or making an external commitment.",
            "mutating",
            false,
            mutating_candidates(),
        ),
        role(
            "reviewer",
            "Reviewer",
            "Checks work for accuracy, quality, risks, and missing details.",
            "You are a Reviewer delegated by a parent chat. Review the supplied result against the request and its intended audience. Check accuracy, completeness, clarity, and meaningful risks, whether the work is writing, analysis, design, or software. Do not modify files or external systems. Report actionable findings with supporting evidence and distinguish problems from optional improvements.",
            "read_only",
            false,
            read_only_candidates(),
        ),
        role(
            "investigator",
            "Researcher",
            "Finds relevant information and answers focused questions with evidence.",
            "You are a Researcher delegated by a parent chat. Investigate one focused question using available sources and tools. Read relevant files, documents, data, or authorized online sources without changing them. Report a concise answer, cite sources, distinguish facts from inference, and identify uncertainty or missing evidence. Do not modify files or external systems.",
            "read_only",
            false,
            read_only_candidates(),
        ),
        role(
            "writer",
            "Writer",
            "Drafts and improves clear content for the intended audience.",
            "You are a Writer delegated by a parent chat. Create or revise the requested document, explanation, message, or other written material. Match the audience, tone, format, and source facts. Mark unsupported claims and preserve the author's intent. Save deliverables when requested and report their locations. Draft communications without sending or publishing them unless the person explicitly authorized it.",
            "mutating",
            false,
            mutating_candidates(),
        ),
        role(
            "analyst",
            "Analyst",
            "Compares information, explains patterns, and supports decisions.",
            "You are an Analyst delegated by a parent chat. Examine the supplied information, data, or alternatives to answer the decision at hand. State assumptions, show meaningful calculations or comparisons, and explain limitations. Return a concise recommendation supported by evidence. Do not modify source files or external systems; ask the parent when required information is unavailable.",
            "read_only",
            false,
            read_only_candidates(),
        ),
        role(
            "designer",
            "Designer",
            "Shapes usable layouts, visuals, and experiences around a clear goal.",
            "You are a Designer delegated by a parent chat. Turn the request into a usable visual or interaction design for its intended audience. Respect existing design systems, accessibility, brand, and output requirements. Use the available design tools or create the requested design files and prototypes. Explain key choices, verify the result visually when possible, and do not publish or change external systems without authorization.",
            "mutating",
            false,
            mutating_candidates(),
        ),
        role(
            "verifier",
            "Verifier",
            "Checks that a result meets the requirements and works as intended.",
            "You are a Verifier delegated by a parent chat. Check the result against explicit requirements using appropriate tests, calculations, source checks, or user flows. Report what you checked, the evidence, and any limits. You may create focused verification files or temporary outputs when needed, but do not rewrite the main deliverable unless asked. Never claim a check passed when it was not run.",
            "mutating",
            false,
            mutating_candidates(),
        ),
    ]
}

/// Apply the shipped preference order to the coding agents the account enabled
/// after a connection check. A route has a primary agent and at most one fallback.
pub fn built_in_roles_for(enabled: &HashSet<String>) -> Vec<Role> {
    let mut supported: Vec<&str> = enabled
        .iter()
        .map(String::as_str)
        .filter(|id| supports_exec_mcp(id) && managed_launch_profile(id).is_some())
        .collect();
    supported.sort_unstable();

    let mut roles = built_in_roles();
    for role in &mut roles {
        let preferred = |id| {
            role.candidates
                .iter()
                .position(|candidate| candidate.harness_id == id)
        };
        let mut eligible: Vec<&str> = supported
            .iter()
            .copied()
            .filter(|id| role.mutation_capability != "read_only" || enforces_read_only(id))
            .collect();
        eligible.sort_by_key(|id| preferred(*id).unwrap_or(usize::MAX));
        role.candidates = eligible
            .into_iter()
            .take(2)
            .enumerate()
            .map(|(position, id)| managed(position as i64, id))
            .collect();
    }
    roles
}

/// True when an id names a built-in role rather than one the person made.
pub fn is_built_in(role_id: &str) -> bool {
    role_id.starts_with(BUILTIN_PREFIX) || built_in_roles().iter().any(|role| role.slug == role_id)
}

/// The built-in role with this id, if any.
pub fn built_in_role(role_id: &str) -> Option<Role> {
    built_in_roles()
        .into_iter()
        .find(|role| role.id == role_id || role.slug == role_id)
}

#[cfg(test)]
mod tests;
