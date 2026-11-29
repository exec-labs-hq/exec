//! What a lead is told it can delegate to right now.

use super::service_delegate_fixture::{delegation, role, writer, ROOT_CONVERSATION};
use crate::store::orchestration::MutationCapability;

const NOW: i64 = 1_700_000_000_000;

#[test]
fn the_root_sees_every_role_with_its_agents_and_its_room() {
    let d = delegation();
    let catalog = d.service.catalog(ROOT_CONVERSATION, NOW).unwrap();

    let names: Vec<_> = catalog.roles.iter().map(|r| r.name.as_str()).collect();
    assert_eq!(
        names,
        [
            "Planner",
            "Builder",
            "Reviewer",
            "Researcher",
            "Writer",
            "Analyst",
            "Designer",
            "Verifier"
        ]
    );
    let planner = &catalog.roles[0];
    assert!(planner.can_delegate, "a planner role leads");
    assert_eq!(planner.mutation, MutationCapability::Mutating);
    assert_eq!(
        (
            planner.agents[0].agent_id.as_str(),
            planner.agents[0].ready,
            planner.agents[0].tier
        ),
        ("antigravity_cli", true, "tools")
    );
    assert!(!catalog.roles[2].can_delegate, "a reviewer is a leaf");

    let capacity = &catalog.capacity;
    assert!(capacity.can_start_read_only && capacity.can_start_mutating);
    assert_eq!(
        (capacity.depth_remaining, capacity.worktree_depth_remaining),
        (4, 1)
    );
    assert_eq!((capacity.window_size, capacity.run_budget_left), (8, 100));
    assert!(catalog.rsi_swarm_enabled && capacity.can_spawn_worktree);
    assert_eq!(capacity.active_rsi_worktrees, 0);

    assert!(
        catalog.adhoc.allowed && catalog.adhoc.may_create_writers && catalog.adhoc.can_delegate
    );
    assert_eq!(
        catalog.adhoc.child_mutation_ceiling,
        MutationCapability::Mutating
    );
    let agents: Vec<_> = catalog
        .adhoc
        .agents
        .iter()
        .map(|a| (a.agent_id.as_str(), a.tier))
        .collect();
    assert_eq!(
        agents,
        [
            ("antigravity_cli", "tools"),
            ("opencode", "tools"),
            ("codex", "tools"),
            ("droid", "observed")
        ]
    );
}

#[test]
fn the_catalog_tells_the_truth_about_the_pen_the_switches_and_the_queue() {
    let d = delegation();
    d.start(vec![writer("w1")]);
    let held = d.service.catalog(ROOT_CONVERSATION, NOW).unwrap().capacity;
    assert!(held.can_start_read_only);
    assert!(!held.can_start_mutating, "the pen is taken");
    assert_eq!(held.write_lease_holder.as_deref(), Some("/root/w1"));
    assert_eq!(held.run_budget_left, 99);

    d.sources.set(|s| {
        s.delegation_enabled = false;
        s.rsi_swarm_enabled = false;
    });
    let off = d.service.catalog(ROOT_CONVERSATION, NOW).unwrap();
    assert!(!off.adhoc.allowed && !off.rsi_swarm_enabled && !off.capacity.can_spawn_worktree);
    assert!(off.roles.iter().all(|r| !r.can_delegate));
}

#[test]
fn a_lead_below_the_root_cannot_spawn_worktrees_and_a_full_window_closes_the_door() {
    let d = delegation();
    d.make_lead(&d.swarm.a.id);
    let below = d.service.catalog("conv-worker-a", NOW).unwrap().capacity;
    assert_eq!(
        (below.depth_remaining, below.worktree_depth_remaining),
        (3, 0)
    );
    assert!(!below.can_spawn_worktree);

    d.delegate(vec![role("r1", "reviewer"), role("r2", "reviewer")])
        .unwrap();
    let full = d
        .service
        .delegate(
            ROOT_CONVERSATION,
            &super::service::DelegateRequest {
                items: vec![role("r3", "reviewer")],
                window: Some(4),
            },
            NOW,
        )
        .unwrap();
    let capacity = d.service.catalog(ROOT_CONVERSATION, NOW).unwrap().capacity;
    assert_eq!(capacity.window_size, 4);
    assert_eq!(
        capacity.window_free, 0,
        "a, b, and the two reviewers fill four places; r3 waits"
    );
    assert!(!capacity.can_start_read_only);
    assert_eq!(
        full.receipts[0].state,
        super::delegate::ReceiptState::Queued
    );
    assert_eq!(capacity.queue_depth, 1);

    assert_eq!(
        d.service.catalog("conv-worker-b", NOW).unwrap_err().code,
        "not_allowed",
        "a leaf has no catalog"
    );
}

#[test]
fn a_read_only_role_is_only_offered_agents_that_can_take_read_only_work() {
    let catalog = delegation()
        .service
        .catalog(ROOT_CONVERSATION, NOW)
        .unwrap();
    let investigator = catalog
        .roles
        .iter()
        .find(|r| r.name == "Researcher")
        .unwrap();
    let ready: Vec<_> = investigator
        .agents
        .iter()
        .filter(|a| a.ready)
        .map(|a| a.agent_id.as_str())
        .collect();
    assert_eq!(
        ready,
        ["antigravity_cli", "codex"],
        "opencode cannot enforce read-only"
    );
    assert!(
        investigator.agents.iter().all(|a| a.agent_id != "opencode"),
        "it is not even listed"
    );
}

#[test]
fn the_on_the_fly_agents_say_which_cannot_take_read_only_work() {
    let catalog = delegation()
        .service
        .catalog(ROOT_CONVERSATION, NOW)
        .unwrap();
    let can_take_read_only: Vec<_> = catalog
        .adhoc
        .agents
        .iter()
        .map(|a| (a.agent_id.as_str(), a.can_take_read_only))
        .collect();
    assert_eq!(
        can_take_read_only,
        [
            ("antigravity_cli", Some(true)),
            ("opencode", Some(false)),
            ("codex", Some(true)),
            ("droid", Some(true))
        ],
        "a terminal agent is not held to the managed read-only rule"
    );
}
