use serde_json::{json, Value};

use super::role_resolver::RoleError;
use super::role_resolver_fixture::{case, SHA};
use super::role_snapshot::RoleSource;
use super::types::SwarmIsolation;
use crate::cloud_api::orchestration::{Role, RoleCandidate};
use crate::store::orchestration::MutationCapability;

#[test]
fn an_adhoc_worker_resolves_with_shared_defaults() {
    let resolved = case().run().unwrap();
    let snapshot = &resolved.snapshot;
    assert_eq!(snapshot.source, RoleSource::Adhoc);
    assert_eq!(
        (snapshot.slug.as_str(), snapshot.name.as_str()),
        ("adhoc", "opt_simd")
    );
    assert_eq!(snapshot.mutation, MutationCapability::ReadOnly);
    assert_eq!(snapshot.isolation, SwarmIsolation::Shared);
    assert!(!snapshot.planner && !snapshot.can_delegate && snapshot.skill_body.is_none());
    assert_eq!(snapshot.candidates.len(), 1);
    assert_eq!(snapshot.candidates[0].agent, "codex");
    assert_eq!(snapshot.candidates[0].mode, "managed");
}

#[test]
fn an_isolated_worker_defaults_to_mutating_and_records_its_base() {
    let mut racing = case();
    racing.isolation = SwarmIsolation::Worktree;
    racing.sha = Some(SHA.into());
    let snapshot = racing.run().unwrap().snapshot;
    assert_eq!(snapshot.mutation, MutationCapability::Mutating);
    assert_eq!(snapshot.base_commit_sha.as_deref(), Some(SHA));
    let explicit = racing
        .spec(json!({ "mutation": "read_only" }))
        .run()
        .unwrap();
    assert_eq!(explicit.snapshot.mutation, MutationCapability::ReadOnly);
}

#[test]
fn the_snapshot_is_canonical_stable_and_hashed() {
    let (first, second) = (case().run().unwrap(), case().run().unwrap());
    assert_eq!(first, second, "a replay is the same role");
    assert!(first.snapshot.role_id.starts_with("adhoc_"));
    assert_eq!(first.snapshot.role_id.len(), "adhoc_".len() + 12);
    let value: Value = serde_json::from_str(&first.snapshot_json).unwrap();
    let keys: Vec<&String> = value.as_object().unwrap().keys().collect();
    assert!(
        keys.windows(2).all(|w| w[0] < w[1]),
        "keys are sorted: {keys:?}"
    );
    assert_eq!(value["v"], 1);
    assert_eq!(first.snapshot_sha256.len(), 64);
    assert_eq!(first.snapshot_sha256, first.snapshot.sha256());

    let other = case()
        .spec(json!({ "instructions": "Something else." }))
        .run()
        .unwrap();
    assert_ne!(other.snapshot.role_id, first.snapshot.role_id);
    assert_ne!(other.snapshot_sha256, first.snapshot_sha256);
}

#[test]
fn a_named_role_resolves_from_builtins_by_slug_or_id() {
    let mut named = case();
    named.spec = None;
    named.role = Some("reviewer");
    let resolved = named.run().unwrap();
    assert_eq!(resolved.snapshot.source, RoleSource::Builtin);
    assert_eq!(resolved.snapshot.mutation, MutationCapability::ReadOnly);
    assert_eq!(resolved.snapshot.candidates[0].agent, "antigravity_cli");

    named.role = Some("implementer");
    assert_eq!(
        named.run().unwrap().snapshot.mutation,
        MutationCapability::Mutating
    );
    named.role = Some("nope");
    let Err(RoleError::UnknownRole { valid }) = named.run() else {
        panic!()
    };
    assert!(valid.contains(&"planner".to_string()) && valid.len() <= 20);
}

#[test]
fn a_role_is_found_by_the_display_name_the_catalog_shows() {
    let mut named = case();
    named.spec = None;
    for (shown, mutation) in [
        ("Reviewer", MutationCapability::ReadOnly),
        (" reviewer ", MutationCapability::ReadOnly),
        ("Builder", MutationCapability::Mutating),
    ] {
        named.role = Some(shown);
        assert_eq!(named.run().unwrap().snapshot.mutation, mutation, "{shown}");
    }
    named.role = Some("Researcher");
    assert_eq!(named.run().unwrap().snapshot.source, RoleSource::Builtin);
}

#[test]
fn a_planner_role_may_delegate_only_when_its_caller_may() {
    let mut planner = case();
    planner.spec = None;
    planner.role = Some("planner");
    assert!(planner.run().unwrap().snapshot.can_delegate);
    planner.caller.can_delegate = false;
    assert_eq!(planner.code(), "exceeds_parent");
}

fn candidate(position: i64, agent: &str) -> RoleCandidate {
    RoleCandidate {
        position,
        interface_mode: "managed".into(),
        harness_id: agent.into(),
        model_id: None,
        model_effort: None,
    }
}

fn team_role() -> Role {
    Role {
        id: "role-team".into(),
        built_in: false,
        slug: "team".into(),
        name: "Team".into(),
        summary: "A team role.".into(),
        instructions: "Do the work.".into(),
        mutation_capability: "mutating".into(),
        planner_capability: false,
        can_delegate: false,
        skill_id: None,
        candidates: vec![candidate(0, "claude_code"), candidate(1, "opencode")],
        route_customized: false,
        route_degraded: false,
    }
}

#[test]
fn a_role_item_may_pick_one_of_the_roles_own_agents() {
    let mut picked = case();
    picked.spec = None;
    picked.role = Some("team");
    picked.directory.custom.push(team_role());

    let default = picked.run().unwrap();
    assert_eq!(
        default.snapshot.candidates.len(),
        1,
        "the unready candidate is dropped"
    );

    picked.agent = Some("opencode");
    let chosen = picked.run().unwrap();
    assert_eq!(chosen.snapshot.candidates[0].agent, "opencode");
    assert_eq!(chosen.snapshot.candidates.len(), 1);
}

#[test]
fn an_agent_the_role_does_not_offer_is_refused_with_the_reason_when_it_is_known() {
    let mut picked = case();
    picked.spec = None;
    picked.role = Some("team");
    picked.directory.custom.push(team_role());

    picked.agent = Some("claude_code");
    assert_eq!(
        picked.run().unwrap_err(),
        RoleError::AgentNotReady {
            agent: "claude_code".into(),
            reason: "not_signed_in"
        },
        "offered but not ready"
    );
    picked.agent = Some("codex");
    assert_eq!(
        picked.code(),
        "agent_not_in_role",
        "not one of the role's agents"
    );
    let refusal = picked.run().unwrap_err().into_refusal();
    assert_eq!(
        refusal.details,
        json!({ "agent": "codex", "valid": ["claude_code", "opencode"] }),
        "the caller is told which agents the role does offer"
    );
    picked.agent = Some("nobody");
    assert_eq!(picked.code(), "agent_not_in_role");
}

#[test]
fn a_spec_names_its_own_agent_so_an_item_level_agent_is_refused() {
    let mut both = case();
    both.agent = Some("codex");
    assert_eq!(
        both.run().unwrap_err(),
        RoleError::InvalidArguments("agent")
    );
}

#[test]
fn a_stored_snapshot_reads_back_exactly_and_a_corrupt_one_is_refused() {
    use super::role_snapshot::RoleSnapshot;
    let mut racer = case();
    racer.isolation = SwarmIsolation::Worktree;
    racer.sha = Some("a".repeat(40));
    let resolved = racer.run().unwrap();
    assert_eq!(
        RoleSnapshot::from_json(&resolved.snapshot_json).unwrap(),
        resolved.snapshot
    );
    for bad in ["", "[]", "{}", r#"{"source":"nope"}"#] {
        assert!(RoleSnapshot::from_json(bad).is_err(), "{bad:?}");
    }
}
