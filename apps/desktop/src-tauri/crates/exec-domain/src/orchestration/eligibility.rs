//! Live delegation eligibility: the single positive resolver.
//!
//! Catalog, start, retry, and queue drain all call
//! [`resolve_for_role`]; nothing else may decide whether an agent can take
//! delegated work. Enablement comes from Agent Settings
//! (`harness_enablements`); readiness comes from a certified launch profile
//! for managed agents and from the Tier-1 terminal catalog for terminal
//! agents. Capacity is reported separately and never hides an agent.

use std::collections::HashMap;

use super::delegation_policy::{
    ERR_AGENT_DISABLED, ERR_AGENT_NOT_READY, can_start_now,
};
use super::launch_profile::managed_launch_profile;
use crate::cloud_api::orchestration::Role;
use crate::store::Store;
use crate::terminal_agents::{
    AgentReadiness, TerminalAgentService, curated_qualified_id,
};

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
        if candidate.interface_mode == "terminal" {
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
                    detail: "This coding agent is enabled but cannot receive delegated tasks yet.".to_string(),
                }),
                Some(item) => {
                    if !item.enabled {
                        out.ineligible.push(IneligibleCandidate {
                            agent_id: candidate.harness_id.clone(),
                            interface_mode: "terminal".to_string(),
                            reason: ERR_AGENT_DISABLED,
                            detail: "Enable this coding agent in Settings before delegating work to it.".to_string(),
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
            if !enabled.contains(&candidate.harness_id) {
                out.ineligible.push(IneligibleCandidate {
                    agent_id: candidate.harness_id.clone(),
                    interface_mode: "managed".to_string(),
                    reason: ERR_AGENT_DISABLED,
                    detail: "Enable this coding agent in Settings before delegating work to it.".to_string(),
                });
            } else if managed_launch_profile(&candidate.harness_id).is_none() {
                out.ineligible.push(IneligibleCandidate {
                    agent_id: candidate.harness_id.clone(),
                    interface_mode: "managed".to_string(),
                    reason: ERR_AGENT_NOT_READY,
                    detail: "This coding agent is enabled but cannot receive delegated tasks yet.".to_string(),
                });
            } else {
                out.eligible.push(EligibleCandidate {
                    agent_id: candidate.harness_id.clone(),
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
            if let Some(known) = eligibility
                .ineligible
                .iter()
                .find(|c| c.agent_id == wanted)
            {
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

/// A queued worker expires exactly when its deadline passed while the
/// shared predicate still refused it. Launch and expiry can never disagree:
///
/// ```text
/// deadline passed + can_start_now     -> claim (never expire)
/// deadline passed + cannot start      -> expire (never claim)
/// ```
pub fn queue_expire_due(eligible: bool, capacity_ok: bool, deadline_passed: bool) -> bool {
    deadline_passed && !can_start_now(eligible, capacity_ok)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn claim_and_expiry_partition_every_overdue_state() {
        // Over the full eligible x capacity matrix, an overdue queue row is
        // claimed or expired, never both and never neither. Both sides call
        // the one shared predicate, so they cannot drift apart.
        for eligible in [false, true] {
            for capacity_ok in [false, true] {
                let claim = queue_claim_due(eligible, capacity_ok);
                let expire = queue_expire_due(eligible, capacity_ok, true);
                assert_ne!(claim, expire, "eligible={eligible} capacity={capacity_ok}");
                assert_eq!(claim, eligible && capacity_ok);
            }
        }
        // Before the deadline nothing expires, even when unstartable.
        assert!(!queue_expire_due(false, false, false));
        assert!(!queue_expire_due(true, true, false));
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
            select_candidate(&eligibility, Some("pi")).expect("eligible").candidate_position,
            2
        );
        assert_eq!(
            select_candidate(&eligibility, Some("codex")).expect_err("disabled").code,
            ERR_AGENT_DISABLED
        );
        assert_eq!(
            select_candidate(&eligibility, Some("ghost")).expect_err("unknown").code,
            ERR_AGENT_NOT_READY
        );
        assert_eq!(
            select_candidate(&eligibility, None).expect("default").agent_id,
            "pi"
        );
        let empty = RoleEligibility::default();
        assert!(select_candidate(&empty, None).is_err());
    }
}
