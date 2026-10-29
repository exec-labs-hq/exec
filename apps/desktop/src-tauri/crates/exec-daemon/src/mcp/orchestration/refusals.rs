//! What a refusal says to an agent: a sentence it can act on, plus the stable
//! code and whether trying again later can help.

use exec_domain::orchestration::refusal::ServiceRefusal;
use exec_mcp_protocol::tool::{ErrorCode, ToolError};
use serde_json::{json, Value};

/// A refusal as the tool error an agent reads.
pub(super) fn refused(refusal: ServiceRefusal) -> ToolError {
    let mut details = json!({ "code": refusal.code, "retryable": refusal.retryable });
    if let (Some(extra), Some(target)) = (refusal.details.as_object(), details.as_object_mut()) {
        target.extend(extra.clone());
    }
    let message = format!("{}{}", sentence(refusal.code), hints(&refusal.details));
    ToolError::new(ErrorCode::ToolFailed, message).with_details(details)
}

/// The two facts an agent needs to fix a call, as words: the field that is wrong and the choices
/// that are valid. Many clients show an agent only the message and never `details`.
fn hints(facts: &Value) -> String {
    let mut words = String::new();
    if let Some(field) = facts.get("field").and_then(Value::as_str) {
        words.push_str(&format!(" The field to fix: {field}."));
    }
    if let Some(valid) = facts.get("valid").and_then(Value::as_array) {
        let names: Vec<&str> = valid.iter().filter_map(Value::as_str).collect();
        if !names.is_empty() {
            words.push_str(&format!(" Valid: {}.", names.join(", ")));
        }
    }
    words
}

/// The words for each code. A code with no entry is a fault of Exec's, not of the call.
fn sentence(code: &str) -> &'static str {
    match code {
        "invalid_arguments" => "One of the arguments is not valid.",
        "invalid_recipient" => "That is not an agent you can send to.",
        "not_related" => "You can only message your parent or an agent you started. Send it to your parent instead.",
        "not_allowed_kind" => "That kind of message is not allowed to that agent.",
        "not_allowed" => "You are not allowed to do that.",
        "person_only" => "Only a person can answer that.",
        "no_parent" => "You have no parent to send to.",
        "recipient_closed" => "That agent has finished.",
        "already_settled" => "You have already finished.",
        "already_answered" => "That question was already answered.",
        "children_outstanding" => "Wait for the agents you started to finish before sending your result.",
        "rate_limited" => "You are sending too fast. Wait a moment and try again.",
        "inbox_full" => "That agent has too many unread messages. Try again later.",
        "inbox_backlog" => "You have too many unread messages. Read your inbox first.",
        "too_long_for_terminal" => "That message is too long for a terminal agent. Shorten it.",
        "not_found" => "Exec could not find that agent.",
        "conflict" => "That key was already used for something different. Use a new key.",
        "duplicate_name" => "An agent already has that name. Give each agent its own name or key.",
        "cycle" => "These agents wait on each other in a circle. Remove one dependency.",
        "unknown_dependency" => "A dependency names an agent that does not exist under you.",
        "parent_closed" => "You can no longer start agents, because you are finishing or have finished.",
        "depth_exceeded" => "You are as deep as agents may go. Do the rest yourself.",
        "nested_worktree_not_allowed" => "Only the root chat may start agents in isolated worktrees. Start them in your own worktree instead.",
        "rsi_swarm_disabled" => "Isolated worktrees are switched off in Settings.",
        "worktree_cohort_full" => "Four isolated worktrees are already in use. Wait for one to finish.",
        "run_budget_exceeded" => "That would pass this run's limit on agents. Nothing was started.",
        "queue_full" => "Too many agents are waiting to start. Try again later.",
        "delegation_disabled" => "Delegation is switched off in Settings.",
        "swarm_off" => "Swarm is off in this chat. Do the work yourself, or ask the person to switch Swarm on in the prompt box.",
        "unknown_role" => "That role does not exist. Use one of the listed roles.",
        "invalid_spec" => "The agent description has a field that is not valid.",
        "exceeds_parent" => "That agent would have more power than you. A read-only agent cannot start writers.",
        "unknown_model" => "That agent does not offer that model or effort.",
        "agent_not_ready" => "That coding agent is not ready.",
        "no_eligible_agent" => "No coding agent is ready for that role.",
        "agent_not_in_role" => "That role does not run on that coding agent. Pick one of the agents listed for it.",
        "prompt_too_large" => "That agent's opening message is too large. Shorten the task.",
        "cannot_stop_self" => "You cannot stop yourself. Send your result and let your parent decide.",
        "not_your_descendant" => "You can only stop agents you started, or theirs.",
        "lease_held" => "Another agent is writing in that worktree. Work on something else or wait.",
        "invalid_winner_path" => "That is not an isolated agent of yours that can be promoted.",
        "already_promoted" => "A winner was already promoted for this round.",
        "promotion_conflict" => "The winner's changes no longer fit your worktree. Its worktree was kept.",
        "quiescence_unconfirmed" => "Exec could not confirm that every agent stopped. Nothing was changed. Try again.",
        "history_truncated" => "Older messages were removed. Start again from the sequence given.",
        "transient" => "Exec could not do that right now. Try again.",
        _ => "Exec could not do that right now.",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Every code a tool can return has words of its own, so none falls through to the generic line.
    #[test]
    fn each_code_has_its_own_sentence_free_of_the_forbidden_words() {
        for code in [
            "invalid_arguments",
            "invalid_recipient",
            "not_related",
            "not_allowed",
            "person_only",
            "children_outstanding",
            "rate_limited",
            "conflict",
            "duplicate_name",
            "cycle",
            "parent_closed",
            "depth_exceeded",
            "nested_worktree_not_allowed",
            "run_budget_exceeded",
            "unknown_role",
            "exceeds_parent",
            "lease_held",
            "invalid_winner_path",
            "already_promoted",
            "quiescence_unconfirmed",
            "history_truncated",
            "cannot_stop_self",
            "not_your_descendant",
            "worktree_cohort_full",
            "rsi_swarm_disabled",
            "delegation_disabled",
            "swarm_off",
            "queue_full",
            "agent_not_in_role",
        ] {
            let words = sentence(code);
            assert_ne!(words, sentence("no_such_code"), "{code} has no sentence");
            for banned in [
                "sidecar",
                "local service",
                "handshake",
                "transport",
                "rejected",
                "bridge",
                "\u{2014}",
            ] {
                assert!(!words.contains(banned), "{code}: {words}");
            }
        }
    }

    /// Clients such as Antigravity show an agent only the message, never `details`, so the field
    /// to fix and the valid choices must be in the sentence or the agent can only guess.
    #[test]
    fn the_field_to_fix_and_the_valid_choices_are_in_the_sentence() {
        let field = refused(ServiceRefusal::new("invalid_arguments").with("field", "agent"));
        assert_eq!(
            field.message,
            "One of the arguments is not valid. The field to fix: agent."
        );
        let valid = refused(
            ServiceRefusal::new("agent_not_in_role")
                .with("agent", "antigravity")
                .with("valid", vec!["pi", "codex"]),
        );
        assert_eq!(
            valid.message,
            "That role does not run on that coding agent. Pick one of the agents listed for it. Valid: pi, codex."
        );
        let plain = refused(ServiceRefusal::new("run_budget_exceeded").with("budgetLeft", 3));
        assert_eq!(
            plain.message,
            sentence("run_budget_exceeded"),
            "other facts stay in details only"
        );
    }

    #[test]
    fn a_refusal_carries_its_code_and_facts_and_never_its_code_in_the_sentence() {
        let error = refused(ServiceRefusal::new("run_budget_exceeded").with("budgetLeft", 3));
        assert_eq!(error.code, ErrorCode::ToolFailed);
        let details = error.details.unwrap();
        assert_eq!(details["code"], "run_budget_exceeded");
        assert_eq!(details["retryable"], false);
        assert_eq!(details["budgetLeft"], 3);
        assert!(!error.message.contains("run_budget_exceeded"));
    }
}
