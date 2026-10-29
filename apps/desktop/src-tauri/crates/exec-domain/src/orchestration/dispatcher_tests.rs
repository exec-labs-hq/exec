use super::dispatcher::{next, BlockReason, Decision, Dependency, DependencyState, FailCode};
use super::dispatcher_fixture::{
    blocked, capacity, failed, input, key_of, row, snapshot, started, NOW,
};
use super::types::SwarmIsolation;

#[test]
fn the_same_snapshot_always_gives_the_same_answer() {
    let rows = vec![row("b", "/root"), row("a", "/root/x"), row("c", "/root")];
    let snap = snapshot(rows);
    assert_eq!(next(&snap, &capacity()), next(&snap, &capacity()));
}

#[test]
fn rows_that_can_never_run_fail_with_their_reason() {
    let mut expired = row("old", "/root");
    expired.deadline_at_ms = NOW;
    let mut race = row("race", "/root");
    race.isolation = SwarmIsolation::Worktree;
    let mut nested = race.clone();
    nested.queue_id = "nested".into();
    nested.caller_worktree_depth = 1;

    let mut snap = snapshot(vec![expired, race.clone(), nested.clone()]);
    let on = next(&snap, &capacity());
    assert_eq!(failed(&on, "old"), Some(FailCode::Expired));
    assert_eq!(
        failed(&on, "nested"),
        Some(FailCode::NestedWorktreeNotAllowed)
    );
    assert_eq!(started(&on), ["race"]);

    snap.rsi_swarm_enabled = false;
    let off = next(&snap, &capacity());
    assert_eq!(failed(&off, "race"), Some(FailCode::RsiSwarmDisabled));
    assert_eq!(FailCode::RsiSwarmDisabled.code(), "rsi_swarm_disabled");
}

#[test]
fn a_row_waits_for_its_dependencies_and_fails_when_one_fails() {
    let pending = Dependency {
        path: "/root/a".into(),
        state: DependencyState::Pending,
    };
    let failed_dep = Dependency {
        path: "/root/b".into(),
        state: DependencyState::Failed,
    };
    let mut waits = row("waits", "/root");
    waits.dependencies = vec![pending.clone(), input("/root/c", "ok")];
    let mut dead = row("dead", "/root");
    dead.dependencies = vec![pending, failed_dep];

    let decisions = next(&snapshot(vec![waits, dead]), &capacity());
    assert_eq!(
        blocked(&decisions, "waits"),
        Some((BlockReason::DependencyPending, vec!["/root/a".to_string()]))
    );
    assert_eq!(failed(&decisions, "dead"), Some(FailCode::DependencyFailed));
    assert!(started(&decisions).is_empty());
}

#[test]
fn a_dependent_starts_with_its_results_cut_to_the_limits() {
    let mut dependent = row("join", "/root");
    dependent.dependencies = (0..6)
        .map(|n| input(&format!("/root/d{n}"), &"x".repeat(3000)))
        .collect();
    let decisions = next(&snapshot(vec![dependent]), &capacity());
    let Decision::Start {
        dependency_inputs, ..
    } = &decisions[0]
    else {
        panic!("expected a start");
    };
    let lengths: Vec<usize> = dependency_inputs
        .iter()
        .map(|i| i.result_text.len())
        .collect();
    assert_eq!(lengths, [2000, 2000, 2000, 2000, 0, 0]);
}

#[test]
fn a_parent_never_runs_more_than_its_window() {
    let rows = (0..5).map(|n| row(&format!("r{n}"), "/root")).collect();
    let mut snap = snapshot(rows);
    snap.active_children_by_parent.insert("/root".into(), 1);
    let mut cap = capacity();
    cap.per_parent_window = 3;
    let decisions = next(&snap, &cap);
    assert_eq!(started(&decisions), ["r0", "r1"]);
    assert_eq!(
        blocked(&decisions, "r2").map(|b| b.0),
        Some(BlockReason::ParentWindowFull)
    );
}

#[test]
fn a_parent_that_asked_for_a_narrower_window_gets_it_and_others_keep_the_default() {
    let mut rows: Vec<_> = (0..4).map(|n| row(&format!("a{n}"), "/root/a")).collect();
    rows.extend((0..4).map(|n| row(&format!("b{n}"), "/root/b")));
    let mut snap = snapshot(rows);
    snap.window_by_parent.insert("/root/a".into(), 1);
    let decisions = next(&snap, &capacity());
    assert_eq!(started(&decisions), ["a0", "b0", "b1", "b2", "b3"]);
    assert_eq!(
        blocked(&decisions, "a1").map(|b| b.0),
        Some(BlockReason::ParentWindowFull)
    );
}

#[test]
fn parents_take_turns_so_a_big_batch_cannot_starve_a_small_one() {
    let mut rows: Vec<_> = (0..6).map(|n| row(&format!("big{n}"), "/root/a")).collect();
    rows.push(row("small", "/root/b"));
    let mut cap = capacity();
    cap.global_free = 2;
    let decisions = next(&snapshot(rows), &cap);
    assert_eq!(started(&decisions), ["big0", "small"]);
}

#[test]
fn four_racers_start_together_each_in_its_own_worktree_and_a_fifth_waits() {
    let rows: Vec<_> = (0..5)
        .map(|n| {
            let mut r = row(&format!("r{n}"), "/root");
            r.isolation = SwarmIsolation::Worktree;
            r.mutating = true;
            r
        })
        .collect();
    let decisions = next(&snapshot(rows), &capacity());
    let keys: Vec<&str> = decisions
        .iter()
        .filter_map(|d| match d {
            Decision::Start {
                worktree_key,
                isolation,
                ..
            } => {
                assert_eq!(*isolation, SwarmIsolation::Worktree);
                Some(worktree_key.as_str())
            }
            _ => None,
        })
        .collect();
    assert_eq!(keys, ["wt_r0", "wt_r1", "wt_r2", "wt_r3"]);
    let (reason, holders) = blocked(&decisions, "r4").unwrap();
    assert_eq!(reason, BlockReason::RsiWindowFull);
    assert_eq!(holders, ["/root/r0", "/root/r1", "/root/r2", "/root/r3"]);
}

#[test]
fn one_writer_at_a_time_in_a_shared_worktree_and_readers_run_beside_it() {
    let mut first = row("w1", "/root");
    first.mutating = true;
    let mut second = row("w2", "/root");
    second.mutating = true;
    second.enqueued_at_ms = 1;
    let mut reader = row("r", "/root");
    reader.enqueued_at_ms = 2;
    let decisions = next(
        &snapshot(vec![first, second.clone(), reader.clone()]),
        &capacity(),
    );
    assert_eq!(started(&decisions), ["w1", "r"]);
    assert_eq!(
        blocked(&decisions, "w2"),
        Some((BlockReason::WriterBusy, vec!["/root/w1".to_string()]))
    );

    let mut snap = snapshot(vec![second, reader]);
    snap.lease_holders
        .insert("thread_1".into(), "/root/held".into());
    let decisions = next(&snap, &capacity());
    assert_eq!(started(&decisions), ["r"]);
    assert_eq!(blocked(&decisions, "w2").unwrap().1, ["/root/held"]);
}

#[test]
fn each_worktree_has_its_own_writer() {
    let mut inside = row("inside", "/root/lead");
    inside.mutating = true;
    inside.caller_worktree_depth = 1;
    inside.caller_worktree_key = "wt_lead".into();
    let mut outside = row("outside", "/root");
    outside.mutating = true;
    let mut snap = snapshot(vec![inside, outside]);
    snap.lease_holders
        .insert("wt_other".into(), "/root/other".into());
    let decisions = next(&snap, &capacity());
    assert_eq!(
        key_of(&decisions, "inside"),
        Some("wt_lead"),
        "a shared child works in its caller's worktree"
    );
    assert_eq!(key_of(&decisions, "outside"), Some("thread_1"));
}

#[test]
fn wakes_go_first_then_leaves_then_coordinators() {
    let mut lead = row("lead", "/root");
    lead.coordinator = true;
    lead.enqueued_at_ms = 0;
    let mut leaf = row("leaf", "/root/p");
    leaf.enqueued_at_ms = 5;
    let mut wake = row("wake", "/root/q");
    wake.wake = true;
    wake.enqueued_at_ms = 9;
    let decisions = next(&snapshot(vec![lead, leaf, wake]), &capacity());
    assert_eq!(started(&decisions), ["wake", "leaf", "lead"]);
}

#[test]
fn a_coordinator_never_takes_the_last_spot_but_a_leaf_may() {
    let mut lead = row("lead", "/root");
    lead.coordinator = true;
    let leaf = row("leaf", "/root/p");
    let mut cap = capacity();
    cap.global_free = 1;
    assert_eq!(
        started(&next(&snapshot(vec![lead.clone(), leaf]), &cap)),
        ["leaf"]
    );
    assert!(started(&next(&snapshot(vec![lead.clone()]), &cap)).is_empty());
    cap.global_free = 2;
    assert_eq!(
        started(&next(&snapshot(vec![lead.clone()]), &cap)),
        ["lead"]
    );
    cap.waiting_free = 0;
    assert!(
        started(&next(&snapshot(vec![lead]), &cap)).is_empty(),
        "no room to wait"
    );
}

#[test]
fn a_harness_out_of_slots_holds_its_rows_while_others_start() {
    let mut claude = row("c", "/root");
    claude.harness = "claude_code".into();
    let codex = row("x", "/root");
    let mut cap = capacity();
    cap.provider_free.insert("claude_code".into(), 0);
    assert_eq!(started(&next(&snapshot(vec![claude, codex]), &cap)), ["x"]);
}

#[test]
fn the_global_limit_is_never_exceeded_in_one_call() {
    let rows = (0..10)
        .map(|n| row(&format!("r{n}"), &format!("/root/p{n}")))
        .collect();
    let mut cap = capacity();
    cap.global_free = 3;
    assert_eq!(started(&next(&snapshot(rows), &cap)).len(), 3);
}
