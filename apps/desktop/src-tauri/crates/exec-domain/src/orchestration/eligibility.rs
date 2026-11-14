//! Live delegation eligibility: the single positive resolver.
//!
//! Catalog, start, retry, and queue drain all call
//! [`resolve_for_role`]; nothing else may decide whether an agent can take
//! delegated work. Enablement comes from Agent Settings
//! (`harness_enablements`); readiness comes from a certified launch profile
//! for managed agents and from the Tier-1 terminal catalog for terminal
//! agents. Capacity is reported separately and never hides an agent.

use std::collections::HashMap;

use super::delegation_policy::{can_start_now, ERR_AGENT_DISABLED, ERR_AGENT_NOT_READY};
use super::launch_profile::managed_launch_profile;
use crate::cloud_api::orchestration::Role;
pub use crate::sessions::requirements::supports_exec_mcp;
use crate::store::Store;
use crate::terminal_agents::{curated_qualified_id, AgentReadiness, TerminalAgentService};

/// Whether a terminal agent is observed-only (`"observed"`) or forwards Exec's
/// MCP tools (`"tools"`).
pub fn terminal_agent_tier(agent_id: &str) -> &'static str {
    let bare = agent_id
        .strip_prefix("terminal:curated:")
        .unwrap_or(agent_id);
    // The curated Antigravity PTY registers Exec's MCP server and forwards the
    // worker capability. This does not certify its separate managed adapter.
    if supports_exec_mcp(bare) || bare == "antigravity" {
        "tools"
    } else {
        "observed"
    }
}

/// One role candidate that may take delegated work now.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct EligibleCandidate {
    pub agent_id: String,
    pub interface_mode: String,
    pub candidate_position: i64,
    pub model_id: Option<String>,
}

/// One role candidate that must not be selected, and why.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct IneligibleCandidate {
    pub agent_id: String,
    pub interface_mode: String,
    pub reason: &'static str,
    pub detail: String,
}

/// The full eligibility picture for one role: what the parent may pick and
/// what it may not, with a reason for everything it may not.
#[derive(Clone, Debug, Default)]
pub struct RoleEligibility {
    pub eligible: Vec<EligibleCandidate>,
    pub ineligible: Vec<IneligibleCandidate>,
}

/// A refused selection with a stable machine code.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SelectionRefusal {
    pub code: &'static str,
    pub message: String,
}

/// Resolve one role against current Settings and readiness.
///
/// Terminal candidates are matched to the terminal catalog by qualified id:
/// a bare id like `antigravity` means the curated agent, while an id that
/// already starts with `terminal:` is used as-is (custom agents).
pub fn resolve_for_role(
    store: &Store,
    agents: &TerminalAgentService,
    user_id: &str,
    role: &Role,
) -> Result<RoleEligibility, String> {
    let enabled = store.enabled_harness_ids(user_id)?;
    let catalog = agents.catalog(store, user_id)?;
    let terminal_by_id: HashMap<&str, _> = catalog
        .items
        .iter()
        .map(|item| (item.id.as_str(), item))
        .collect();

    let mut out = RoleEligibility::default();
    for candidate in &role.candidates {
        let migrated_managed = if candidate.interface_mode == "terminal" {
            let qualified = if candidate.harness_id.starts_with("terminal:") {
                candidate.harness_id.clone()
            } else {
                curated_qualified_id(&candidate.harness_id)
            };
            if terminal_by_id.contains_key(qualified.as_str()) {
                None
            } else {
                super::agent_views::promoted_managed_harness_id(&candidate.harness_id)
            }
        } else {
            None
        };
        if candidate.interface_mode == "terminal" && migrated_managed.is_none() {
            let qualified = if candidate.harness_id.starts_with("terminal:") {
                candidate.harness_id.clone()
            } else {
                curated_qualified_id(&candidate.harness_id)
            };
            match terminal_by_id.get(qualified.as_str()) {
                None => out.ineligible.push(IneligibleCandidate {
                    agent_id: candidate.harness_id.clone(),
                    interface_mode: "terminal".to_string(),
                    reason: ERR_AGENT_NOT_READY,
                    detail: "This coding agent is enabled but cannot receive delegated tasks yet."
                        .to_string(),
                }),
                Some(item) => {
                    if !item.enabled {
                        out.ineligible.push(IneligibleCandidate {
                            agent_id: candidate.harness_id.clone(),
                            interface_mode: "terminal".to_string(),
                            reason: ERR_AGENT_DISABLED,
                            detail:
                                "Enable this coding agent in Settings before delegating work to it."
                                    .to_string(),
                        });
                    } else if !matches!(item.readiness, AgentReadiness::Ready)
                        || !item.accepts_launch_prompt
                    {
                        let detail = match item.reason {
                            Some(reason) => format!("Terminal agent is not ready: {reason}."),
                            None => "This coding agent is enabled but cannot receive delegated tasks yet.".to_string(),
                        };
                        out.ineligible.push(IneligibleCandidate {
                            agent_id: candidate.harness_id.clone(),
                            interface_mode: "terminal".to_string(),
                            reason: ERR_AGENT_NOT_READY,
                            detail,
                        });
                    } else {
                        out.eligible.push(EligibleCandidate {
                            agent_id: candidate.harness_id.clone(),
                            interface_mode: "terminal".to_string(),
                            candidate_position: candidate.position,
                            model_id: None,
                        });
                    }
                }
            }
        } else {
            let target_id = migrated_managed.unwrap_or(candidate.harness_id.as_str());
            if !enabled.contains(target_id) {
                out.ineligible.push(IneligibleCandidate {
                    agent_id: target_id.to_string(),
                    interface_mode: "managed".to_string(),
                    reason: ERR_AGENT_DISABLED,
                    detail: "Enable this coding agent in Settings before delegating work to it."
                        .to_string(),
                });
            } else if managed_launch_profile(target_id).is_none() {
                out.ineligible.push(IneligibleCandidate {
                    agent_id: target_id.to_string(),
                    interface_mode: "managed".to_string(),
                    reason: ERR_AGENT_NOT_READY,
                    detail: "This coding agent is enabled but cannot receive delegated tasks yet."
                        .to_string(),
                });
            } else {
                out.eligible.push(EligibleCandidate {
                    agent_id: target_id.to_string(),
                    interface_mode: "managed".to_string(),
                    candidate_position: candidate.position,
                    model_id: candidate.model_id.clone(),
                });
            }
        }
    }
    Ok(out)
}

/// Pick the candidate a start request resolves to.
///
/// An explicit `--agent` must name an eligible candidate; naming a disabled
/// or unready one is a precise refusal, never a silent substitution.
pub fn select_candidate<'a>(
    eligibility: &'a RoleEligibility,
    requested: Option<&str>,
) -> Result<&'a EligibleCandidate, SelectionRefusal> {
    match requested {
        Some(wanted) => {
            if let Some(hit) = eligibility.eligible.iter().find(|c| c.agent_id == wanted) {
                return Ok(hit);
            }
            if let Some(known) = eligibility.ineligible.iter().find(|c| c.agent_id == wanted) {
                return Err(SelectionRefusal {
                    code: known.reason,
                    message: known.detail.clone(),
                });
            }
            Err(SelectionRefusal {
                code: ERR_AGENT_NOT_READY,
                message: "That coding agent is not available for this role.".to_string(),
            })
        }
        None => eligibility.eligible.first().ok_or_else(|| {
            let (code, message) = eligibility
                .ineligible
                .first()
                .map(|c| (c.reason, c.detail.clone()))
                .unwrap_or((
                    ERR_AGENT_NOT_READY,
                    "This role has no coding agent Exec can run right now.".to_string(),
                ));
            SelectionRefusal { code, message }
        }),
    }
}

/// A queued worker may be claimed for launch exactly when the shared
/// startability predicate holds. Queues never invent their own rule.
pub fn queue_claim_due(eligible: bool, capacity_ok: bool) -> bool {
    can_start_now(eligible, capacity_ok)
}

/// Whether a queued request has waited long enough to be worth reporting.
///
/// Purely a reporting predicate. Nothing in the start path consults it, so a
/// stale request is claimed the moment capacity allows, exactly like a fresh
/// one. Long-running plans depend on that: waiting a week is normal, and the
/// system must surface it without acting on it.
pub fn queue_is_stale(age_ms: i64) -> bool {
    age_ms >= super::delegation_policy::QUEUE_STALE_AFTER_MS
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn claiming_depends_only_on_eligibility_and_capacity() {
        for eligible in [false, true] {
            for capacity_ok in [false, true] {
                assert_eq!(
                    queue_claim_due(eligible, capacity_ok),
                    eligible && capacity_ok
                );
            }
        }
    }

    #[test]
    fn a_stale_request_is_still_claimable() {
        let a_week = 7 * 24 * 60 * 60 * 1000;
        assert!(queue_is_stale(a_week));
        assert!(queue_claim_due(true, true));
    }

    #[test]
    fn staleness_threshold_is_exact_and_not_early() {
        use super::super::delegation_policy::QUEUE_STALE_AFTER_MS;
        assert!(!queue_is_stale(0));
        assert!(!queue_is_stale(QUEUE_STALE_AFTER_MS - 1));
        assert!(queue_is_stale(QUEUE_STALE_AFTER_MS));
    }

    #[test]
    fn supports_exec_mcp_includes_pi_claude_codex_and_opencode() {
        for id in ["pi", "claude_code", "codex", "opencode"] {
            assert!(supports_exec_mcp(id), "{id}");
        }
        assert_eq!(terminal_agent_tier("droid"), "observed");
        assert_eq!(terminal_agent_tier("terminal:curated:codex"), "tools");
    }

    #[test]
    fn requested_agent_selects_or_refuses_precisely() {
        let eligibility = RoleEligibility {
            eligible: vec![EligibleCandidate {
                agent_id: "pi".to_string(),
                interface_mode: "managed".to_string(),
                candidate_position: 2,
                model_id: None,
            }],
            ineligible: vec![IneligibleCandidate {
                agent_id: "codex".to_string(),
                interface_mode: "managed".to_string(),
                reason: ERR_AGENT_DISABLED,
                detail: "Enable it.".to_string(),
            }],
        };
        assert_eq!(
            select_candidate(&eligibility, Some("pi"))
                .unwrap()
                .candidate_position,
            2
        );
        assert_eq!(
            select_candidate(&eligibility, Some("codex"))
                .unwrap_err()
                .code,
            ERR_AGENT_DISABLED
        );
        assert_eq!(
            select_candidate(&eligibility, Some("ghost"))
                .unwrap_err()
                .code,
            ERR_AGENT_NOT_READY
        );
        assert_eq!(select_candidate(&eligibility, None).unwrap().agent_id, "pi");
        assert!(select_candidate(&RoleEligibility::default(), None).is_err());
    }
}
