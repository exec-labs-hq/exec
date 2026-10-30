//! A lead stops or interrupts what is below it.

use super::delegate::ReceiptState;
use super::message::MessageKind;
use super::service_delegate_fixture::{
    delegation, racer, role, writer, Delegation, ROOT_CONVERSATION,
};
use crate::store::orchestration::{StopMode, StopState};

fn stop(
    d: &Delegation,
    target: &str,
    mode: StopMode,
) -> Result<crate::store::orchestration::AgentStop, super::refusal::ServiceRefusal> {
    d.service
        .stop(ROOT_CONVERSATION, target, mode, super::support::now_ms())
}

fn code(d: &Delegation, target: &str) -> &'static str {
    stop(d, target, StopMode::Stop).unwrap_err().code
}

#[test]
fn a_stop_is_committed_swept_and_leaves_its_target_able_only_to_read_back() {
    let d = delegation();
    let ids = d.start(vec![writer("w1")]);

    let stopped = stop(&d, "/root/w1", StopMode::Stop).unwrap();

    assert_eq!(stopped.state, StopState::Stopping);
    assert_eq!(stopped.affected, 1);
    assert!(stopped.operation_id.is_some());
    assert_eq!(
        *d.fakes.runtime.sweeps.lock().unwrap(),
        1,
        "the teardown was started"
    );
    // The fake sweeper has run it: the worker is over and its pen is free.
    assert_eq!(
        d.text(&format!(
            "SELECT state FROM orchestration_workers WHERE id = '{}'",
            ids[0]
        )),
        "stopped"
    );
    assert_eq!(d.count("SELECT COUNT(*) FROM worktree_write_leases"), 0);
    assert_eq!(
        d.text(&format!(
            "SELECT orchestration FROM mcp_conversation_capabilities WHERE conversation_id = '{}'",
            d.conversation_of(&ids[0])
        )),
        "readback"
    );
}

#[test]
fn stopping_a_lead_stops_everything_below_it_and_cancels_what_it_queued() {
    let d = delegation();
    d.make_lead(&d.swarm.a.id);
    // `a` already has `leaf` below it. It queues two more that cannot start yet.
    let delegated = d
        .delegate_from(
            "conv-worker-a",
            vec![role("x1", "reviewer"), role("x2", "reviewer")],
            Some(1),
        )
        .unwrap();
    assert!(delegated
        .receipts
        .iter()
        .any(|r| r.state == ReceiptState::Queued));
    let budget_before = delegated.totals.run_budget_left;

    let stopped = stop(&d, "/root/a", StopMode::Stop).unwrap();

    assert_eq!(stopped.state, StopState::Stopping);
    assert!(
        stopped
            .targets
            .iter()
            .any(|t| t.worker_id == d.swarm.leaf.id),
        "the leaf below a is stopped too"
    );
    assert_eq!(
        d.count("SELECT COUNT(*) FROM orchestration_queued_requests"),
        0,
        "queued items never start"
    );
    assert_eq!(
        d.count("SELECT COUNT(*) FROM orchestration_workers WHERE name IN ('x1','x2') AND state = 'stopped'"),
        2,
        "they are on record as stopped, and a dependent would learn they never finish"
    );
    let after = d.delegate(vec![role("fresh", "reviewer")]).unwrap();
    assert_eq!(
        after.totals.run_budget_left,
        budget_before - 1,
        "a cancelled item stays counted"
    );
    let refused = d
        .delegate_from("conv-worker-a", vec![role("late", "reviewer")], None)
        .unwrap_err();
    assert_eq!(
        refused.code, "parent_closed",
        "a stopped lead admits nothing more"
    );
}

#[test]
fn a_repeated_stop_is_the_same_stop_and_a_finished_target_has_nothing_to_stop() {
    let d = delegation();
    d.sources.set(|s| s.machine_running_ceiling = 16);
    *d.fakes.runtime.stuck.lock().unwrap() = true;
    d.start(vec![role("r1", "reviewer")]);

    let first = stop(&d, "/root/r1", StopMode::Stop).unwrap();
    let again = stop(&d, "/root/r1", StopMode::Stop).unwrap();
    assert_eq!(
        first.operation_id, again.operation_id,
        "one operation, however often it is asked"
    );
    assert_eq!(
        d.count("SELECT COUNT(*) FROM orchestration_stop_operations"),
        1
    );

    *d.fakes.runtime.stuck.lock().unwrap() = false;
    d.fakes.runtime.pump();
    let done = stop(&d, "/root/r1", StopMode::Stop).unwrap();
    assert_eq!((done.state, done.affected), (StopState::Stopped, 0));
}

#[test]
fn only_a_descendant_can_be_stopped() {
    let d = delegation();
    d.make_lead(&d.swarm.a.id);
    assert_eq!(code(&d, "/root"), "cannot_stop_self");
    assert_eq!(code(&d, "/root/ghost"), "not_found");
    assert_eq!(code(&d, "not a path"), "invalid_arguments");
    let from_a = d
        .service
        .stop("conv-worker-a", "/root/b", StopMode::Stop, 1)
        .unwrap_err();
    assert_eq!(
        from_a.code, "not_your_descendant",
        "a lead cannot stop its sibling"
    );
    let up = d
        .service
        .stop("conv-worker-a", "/root", StopMode::Stop, 1)
        .unwrap_err();
    assert_eq!(up.code, "not_your_descendant", "nor its parent");
    let leaf = d
        .service
        .stop("conv-worker-b", "/root/a", StopMode::Stop, 1)
        .unwrap_err();
    assert_eq!(leaf.code, "not_allowed", "a leaf may not stop anything");
}

#[test]
fn an_interrupt_ends_only_the_turn_and_tells_the_stopper() {
    let d = delegation();
    let ids = d.start(vec![role("r1", "reviewer")]);

    let interrupted = stop(&d, "/root/r1", StopMode::Interrupt).unwrap();

    assert_eq!(
        (interrupted.state, interrupted.affected),
        (StopState::Interrupted, 1)
    );
    assert!(interrupted.operation_id.is_none());
    assert_eq!(
        d.text(&format!(
            "SELECT turn_phase FROM orchestration_workers WHERE id = '{}'",
            ids[0]
        )),
        "idle"
    );
    assert_eq!(
        d.text(&format!(
            "SELECT idle_reason FROM orchestration_workers WHERE id = '{}'",
            ids[0]
        )),
        "interrupted"
    );
    assert_eq!(
        d.text(&format!(
            "SELECT state FROM orchestration_workers WHERE id = '{}'",
            ids[0]
        )),
        "active",
        "the agent is kept"
    );
    assert_eq!(
        d.count("SELECT COUNT(*) FROM orchestration_messages WHERE event = 'interrupted'"),
        1
    );
    assert_eq!(
        *d.fakes.runtime.sweeps.lock().unwrap(),
        0,
        "nothing is torn down"
    );

    d.finalize(&ids[0], super::service::Ending::Stopped("user_stopped"))
        .unwrap();
    assert_eq!(
        stop(&d, "/root/r1", StopMode::Interrupt).unwrap_err().code,
        "recipient_closed"
    );
}

#[test]
fn stopping_an_isolated_worker_prunes_its_worktree_whether_running_or_completed() {
    let d = delegation();
    let ids = d.start(vec![racer("opt_a"), racer("opt_b")]);
    for id in &ids {
        d.seed(id);
    }
    d.say(&ids[1], "parent", MessageKind::Result, "done", None)
        .unwrap();
    d.finalize(&ids[1], super::service::Ending::Reported)
        .unwrap();

    let stopped_live = stop(&d, "/root/opt_a", StopMode::Stop).unwrap();
    assert_eq!(stopped_live.state, StopState::Stopping);
    let stopped_done = stop(&d, "/root/opt_b", StopMode::Stop).unwrap();
    assert_eq!(
        (stopped_done.state, stopped_done.affected),
        (StopState::Stopped, 1)
    );

    assert_eq!(
        d.count("SELECT COUNT(*) FROM orchestration_workers WHERE isolation = 'worktree' AND worktree_cleaned_at_ms IS NULL"),
        0,
        "both stopped worktrees are pruned and their cohort slots freed"
    );
    assert_eq!(d.fakes.worktrees.pruned.lock().unwrap().len(), 2);
}
