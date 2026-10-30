use serde_json::json;

use super::role_resolver::RoleError;
use super::role_resolver_fixture::{case, SHA};
use super::types::SwarmIsolation;
use crate::store::orchestration::MutationCapability;

#[test]
fn the_guards_fire_in_order_with_stable_codes() {
    let mut c = case();
    c.policy.delegation_enabled = false;
    c.policy.rsi_swarm_enabled = false;
    c.isolation = SwarmIsolation::Worktree;
    c.caller.worktree_depth = 1;
    c.sha = Some("nothex".into());
    c.spec = None;
    assert_eq!(c.code(), "delegation_disabled");
    c.policy.delegation_enabled = true;
    assert_eq!(c.code(), "rsi_swarm_disabled");
    c.policy.rsi_swarm_enabled = true;
    assert_eq!(c.code(), "nested_worktree_not_allowed");
    c.caller.worktree_depth = 0;
    assert_eq!(c.run(), Err(RoleError::InvalidArguments("baseCommitSha")));
    c.sha = None;
    assert_eq!(
        c.run(),
        Err(RoleError::InvalidArguments("role")),
        "neither role nor spec"
    );
}

#[test]
fn exactly_one_of_role_and_spec_and_a_base_only_with_a_worktree() {
    let mut both = case();
    both.role = Some("reviewer");
    assert_eq!(both.run(), Err(RoleError::InvalidArguments("role")));
    let mut shared_base = case();
    shared_base.sha = Some(SHA.into());
    assert_eq!(
        shared_base.run(),
        Err(RoleError::InvalidArguments("baseCommitSha"))
    );
    for sha in ["abc123".to_string(), "a".repeat(41), "ABCDEF1".to_string()] {
        let mut bad = case();
        bad.isolation = SwarmIsolation::Worktree;
        bad.sha = Some(sha.clone());
        assert_eq!(bad.code(), "invalid_arguments", "{sha}");
    }
}

#[test]
fn an_invalid_spec_names_its_field() {
    let bad = case().spec(json!({ "instructions": "" }));
    assert_eq!(
        bad.run(),
        Err(RoleError::InvalidSpec {
            field: "instructions".into()
        })
    );
    let terminal_model = case().spec(json!({ "agent": "droid", "model": "m" }));
    assert_eq!(
        terminal_model.run(),
        Err(RoleError::InvalidSpec {
            field: "model".into()
        })
    );
    let orphan_effort = case().spec(json!({ "effort": "high" }));
    assert_eq!(
        orphan_effort.run(),
        Err(RoleError::InvalidSpec {
            field: "effort".into()
        })
    );
    let bad_fallback = case().spec(json!({ "fallback": { "agent": "droid", "effort": "x" } }));
    assert_eq!(
        bad_fallback.run(),
        Err(RoleError::InvalidSpec {
            field: "fallback.effort".into()
        })
    );
}

#[test]
fn a_child_never_exceeds_its_parent() {
    let mut reader = case();
    reader.caller.mutation = MutationCapability::ReadOnly;
    assert!(
        reader.run().is_ok(),
        "a read-only child of a read-only parent"
    );
    let writer = case().spec(json!({ "mutation": "mutating" }));
    let mut read_only_parent = writer;
    read_only_parent.caller.mutation = MutationCapability::ReadOnly;
    assert_eq!(read_only_parent.code(), "exceeds_parent");
    let mut racer = case();
    racer.caller.mutation = MutationCapability::ReadOnly;
    racer.isolation = SwarmIsolation::Worktree;
    assert_eq!(racer.code(), "exceeds_parent");
    let mut named = case();
    named.spec = None;
    named.role = Some("implementer");
    named.caller.mutation = MutationCapability::ReadOnly;
    assert_eq!(
        named.code(),
        "exceeds_parent",
        "a Settings or built-in role is held to it too"
    );
}

#[test]
fn delegate_rights_need_the_parents_rights_depth_room_and_tools() {
    let lead = || case().spec(json!({ "canDelegate": true }));
    assert!(lead().run().unwrap().snapshot.can_delegate);
    let mut no_right = lead();
    no_right.caller.can_delegate = false;
    assert_eq!(no_right.code(), "exceeds_parent");
    let mut deep = lead();
    deep.caller.depth = 3;
    assert_eq!(deep.code(), "depth_exceeded");
    deep.caller.depth = 2;
    assert!(deep.run().is_ok());
    let toolless = lead().spec(json!({ "agent": "droid" }));
    assert_eq!(
        toolless.run(),
        Err(RoleError::AgentNotReady {
            agent: "droid".into(),
            reason: "no_tools"
        })
    );
}

#[test]
fn a_spec_agent_must_be_ready_and_a_role_needs_one_ready_candidate() {
    let unready = case().spec(json!({ "agent": "claude_code" }));
    assert_eq!(
        unready.run(),
        Err(RoleError::AgentNotReady {
            agent: "claude_code".into(),
            reason: "not_signed_in"
        })
    );
    let unknown = case().spec(json!({ "agent": "ghost" }));
    assert_eq!(
        unknown.run(),
        Err(RoleError::AgentNotReady {
            agent: "ghost".into(),
            reason: "unknown_agent"
        })
    );
    let bad_fallback = case().spec(json!({ "fallback": { "agent": "claude_code" } }));
    assert_eq!(bad_fallback.code(), "agent_not_ready");

    let mut named = case();
    named.spec = None;
    named.role = Some("reviewer");
    // Reviewer's agents are codex, claude_code and pi: none of them is ready here.
    named
        .view
        .agents
        .retain(|a| a.id == "claude_code" || a.id == "droid");
    assert_eq!(named.code(), "no_eligible_agent");
}

#[test]
fn a_model_and_effort_must_be_offered_when_the_list_is_known() {
    let good = case().spec(json!({ "model": "gpt-5", "effort": "high" }));
    assert!(good.run().is_ok());
    let bad_model = case().spec(json!({ "model": "gpt-9" }));
    assert_eq!(
        bad_model.run(),
        Err(RoleError::UnknownModel {
            valid: vec!["gpt-5".into()]
        })
    );
    let bad_effort = case().spec(json!({ "model": "gpt-5", "effort": "max" }));
    assert_eq!(
        bad_effort.run(),
        Err(RoleError::UnknownModel {
            valid: vec!["low".into(), "high".into()]
        })
    );
    let mut unknown_list =
        case().spec(json!({ "agent": "opencode", "mutation": "mutating", "model": "anything" }));
    assert!(
        unknown_list.run().is_ok(),
        "no list, so the model passes through"
    );
    unknown_list.spec = None;
}

#[test]
fn a_fallback_becomes_the_second_candidate() {
    let both = case().spec(json!({ "mutation": "mutating", "fallback": { "agent": "opencode" } }));
    let candidates = both.run().unwrap().snapshot.candidates;
    let order: Vec<(i64, &str)> = candidates
        .iter()
        .map(|c| (c.position, c.agent.as_str()))
        .collect();
    assert_eq!(order, [(0, "codex"), (1, "opencode")]);
}

#[test]
fn a_snapshot_too_large_to_launch_is_refused_at_delegate_time() {
    let mut big = case();
    big.spec = None;
    big.role = Some("big");
    let mut role = big.directory.builtin[0].clone();
    role.id = "big".into();
    role.slug = "big".into();
    role.instructions = "x".repeat(50_000);
    big.directory.organization.push(role);
    assert_eq!(big.code(), "prompt_too_large");
}
