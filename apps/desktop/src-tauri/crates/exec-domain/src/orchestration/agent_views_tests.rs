use std::collections::{BTreeMap, HashSet};

use super::*;
use crate::terminal_agents::{AgentCatalogItem, TerminalAgentDetail};

fn terminal(id: &str, enabled: bool, readiness: AgentReadiness, prompt: bool) -> AgentCatalogItem {
    AgentCatalogItem {
        id: id.into(),
        experience: "terminal",
        source: "curated",
        display_name: id.into(),
        description: String::new(),
        icon: String::new(),
        order: 0,
        enabled,
        readiness,
        reason: matches!(readiness, AgentReadiness::NotInstalled).then_some("not_installed"),
        version: None,
        installation_url: None,
        accepts_launch_prompt: prompt,
        can_write_lessons: false,
        terminal: TerminalAgentDetail {
            starts_as: String::new(),
            found: true,
            location: None,
            program: None,
            launch_args: vec![],
            probe_args: vec![],
            editable: false,
        },
    }
}

fn by_id(views: &[AgentView], id: &str) -> AgentView {
    views.iter().find(|v| v.id == id).unwrap().clone()
}

#[test]
fn a_managed_agent_is_ready_only_when_enabled_and_has_tools_only_when_it_attaches_them() {
    let enabled: HashSet<String> = ["codex".to_string(), "opencode".to_string()].into();
    let views = agent_views(&enabled, &BTreeMap::new(), &[]);

    let codex = by_id(&views, "codex");
    assert_eq!(
        (codex.mode, codex.has_tools, codex.not_ready),
        (InterfaceMode::Managed, true, None)
    );
    assert!(
        by_id(&views, "opencode").has_tools,
        "opencode attaches Exec's tools"
    );
    assert_eq!(by_id(&views, "pi").not_ready, Some("agent_disabled"));
    assert_eq!(
        views.len(),
        12,
        "every certified managed agent is listed, ready or not"
    );
}

#[test]
fn the_models_an_agent_offers_travel_with_it() {
    let models = BTreeMap::from([(
        "codex".to_string(),
        vec![ModelView {
            id: "gpt-5".into(),
            efforts: vec![],
        }],
    )]);
    let views = agent_views(&["codex".to_string()].into(), &models, &[]);
    assert_eq!(by_id(&views, "codex").models[0].id, "gpt-5");
    assert!(by_id(&views, "pi").models.is_empty());
}

#[test]
fn a_terminal_agent_is_ready_only_when_enabled_installed_and_able_to_take_a_first_message() {
    let items = [
        terminal("terminal:curated:droid", true, AgentReadiness::Ready, true),
        terminal(
            "terminal:curated:antigravity",
            false,
            AgentReadiness::Ready,
            true,
        ),
        terminal(
            "terminal:curated:mistral_vibe",
            true,
            AgentReadiness::NotInstalled,
            true,
        ),
        terminal("terminal:custom:mine", true, AgentReadiness::Ready, false),
    ];
    let views = agent_views(&HashSet::new(), &BTreeMap::new(), &items);

    let droid = by_id(&views, "droid");
    assert_eq!(
        (droid.mode, droid.has_tools, droid.not_ready),
        (InterfaceMode::Terminal, false, None)
    );
    assert_eq!(
        by_id(&views, "antigravity").not_ready,
        Some("agent_disabled")
    );
    assert_eq!(
        by_id(&views, "mistral_vibe").not_ready,
        Some("not_installed"),
        "the reason it is not ready"
    );
    assert_eq!(
        by_id(&views, "terminal:custom:mine").not_ready,
        Some("agent_not_ready"),
        "a custom agent keeps its full id"
    );
}

#[test]
fn a_curated_terminal_agent_is_named_the_way_roles_name_it() {
    assert_eq!(terminal_agent_id("terminal:curated:droid"), "droid");
    assert_eq!(terminal_agent_id("terminal:custom:x"), "terminal:custom:x");
}

#[test]
fn antigravity_terminal_leads_receive_tools_at_admission_and_launch() {
    let items = [terminal(
        "terminal:curated:antigravity",
        true,
        AgentReadiness::Ready,
        true,
    )];
    let views = agent_views(&HashSet::new(), &BTreeMap::new(), &items);
    let mut lead = crate::orchestration::role_resolver_fixture::case().spec(serde_json::json!({
        "agent": "antigravity",
        "canDelegate": true,
        "mutation": "read_only"
    }));
    lead.view.agents = views;
    let resolved = lead.run().expect("the curated PTY forwards Exec's tools");
    assert!(resolved.snapshot.can_delegate);
    assert_eq!(resolved.snapshot.candidates[0].mode, "terminal");
    for id in ["antigravity", "terminal:curated:antigravity"] {
        assert_eq!(super::super::eligibility::terminal_agent_tier(id), "tools");
    }
    assert!(crate::sessions::requirements::supports_exec_mcp(
        "antigravity_cli"
    ));
    assert!(
        !crate::sessions::requirements::supports_exec_mcp("prime_agent"),
        "an adapter without Exec MCP cannot run a Loop"
    );
}

#[test]
fn a_custom_terminal_cannot_inherit_curated_antigravity_tools() {
    let items = [terminal(
        "terminal:custom:antigravity",
        true,
        AgentReadiness::Ready,
        true,
    )];
    let views = agent_views(&HashSet::new(), &BTreeMap::new(), &items);
    assert!(!by_id(&views, "terminal:custom:antigravity").has_tools);
}

#[test]
fn a_qualified_terminal_candidate_is_found_by_its_short_name() {
    use crate::cloud_api::orchestration::RoleCandidate;
    let candidate = |mode: &str, id: &str| RoleCandidate {
        position: 0,
        interface_mode: mode.to_string(),
        harness_id: id.to_string(),
        model_id: None,
        model_effort: None,
    };
    let mut roles = crate::orchestration::builtins::built_in_roles();
    roles[0].candidates = vec![
        candidate("terminal", "terminal:curated:droid"),
        candidate("terminal", "terminal:curated:antigravity"),
        candidate("terminal", "terminal:custom:mine"),
        candidate("managed", "codex"),
    ];
    normalize_terminal_candidates(&mut roles);
    let resolved: Vec<_> = roles[0]
        .candidates
        .iter()
        .map(|c| (c.interface_mode.as_str(), c.harness_id.as_str()))
        .collect();
    assert_eq!(
        resolved,
        [
            ("terminal", "droid"),
            ("managed", "antigravity_cli"),
            ("terminal", "terminal:custom:mine"),
            ("managed", "codex"),
        ]
    );
}
