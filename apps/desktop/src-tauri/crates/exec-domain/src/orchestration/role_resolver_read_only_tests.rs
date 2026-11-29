//! A read-only role only ever resolves onto an agent that can enforce read-only.
//!
//! OpenCode cannot, so a read-only worker launched on it fails at once. The refusal
//! has to come while the lead is still choosing, not after the worker has "started".

use serde_json::json;

use super::role_resolver::AgentView;
use super::role_resolver_fixture::{agent, case};
use crate::store::orchestration::InterfaceMode;

fn ready(id: &str) -> AgentView {
    agent(id, InterfaceMode::Managed, true, None)
}

#[test]
fn a_read_only_role_is_never_offered_opencode() {
    let mut investigator = case();
    investigator.spec = None;
    investigator.role = Some("investigator");
    // The only agent that is ready is the one that cannot take read-only work.
    investigator.view.agents = vec![ready("opencode")];
    assert_eq!(investigator.code(), "no_eligible_agent");
}

#[test]
fn a_read_only_role_runs_on_an_agent_that_can_enforce_it() {
    for role in ["investigator", "reviewer"] {
        let mut named = case();
        named.spec = None;
        named.role = Some(role);
        named.view.agents = vec![ready("opencode"), ready("pi")];
        let agents: Vec<_> = named
            .run()
            .unwrap()
            .snapshot
            .candidates
            .into_iter()
            .map(|c| c.agent)
            .collect();
        assert_eq!(agents, ["pi"], "{role}");
    }
}

#[test]
fn an_on_the_fly_read_only_worker_on_opencode_is_refused_with_the_reason() {
    let refused = case()
        .spec(json!({ "agent": "opencode", "mutation": "read_only" }))
        .run()
        .unwrap_err();
    assert_eq!(refused.code(), "agent_not_ready");
    let refusal = refused.into_refusal();
    assert_eq!(refusal.details["reason"], "cannot_enforce_read_only");
    assert_eq!(refusal.details["agent"], "opencode");
}

#[test]
fn mutating_work_defaults_to_antigravity_and_opencode_still_takes_it_when_asked() {
    let on_opencode = case().spec(json!({ "agent": "opencode", "mutation": "mutating" }));
    assert!(on_opencode.run().is_ok());
    let mut implementer = case();
    implementer.spec = None;
    implementer.role = Some("implementer");
    assert_eq!(
        implementer.run().unwrap().snapshot.candidates[0].agent,
        "antigravity_cli"
    );
}
