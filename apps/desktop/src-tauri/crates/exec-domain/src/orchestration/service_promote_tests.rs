//! Bringing a winning isolated worktree back to the chat.

use super::message::MessageKind;
use super::service_delegate_fixture::{
    delegation, racer, role, writer, Delegation, ROOT_CONVERSATION,
};

const NOW: i64 = 1_700_000_000_000;

fn promote(
    d: &Delegation,
    path: &str,
) -> Result<super::service::Promoted, super::refusal::ServiceRefusal> {
    d.service
        .promote(ROOT_CONVERSATION, path, super::support::now_ms())
}

/// Two racers, started, bound, and seeded. Returns their worker ids.
fn race(d: &Delegation) -> Vec<String> {
    let ids = d.start(vec![racer("opt_a"), racer("opt_b")]);
    for id in &ids {
        d.seed(id);
    }
    ids
}

#[test]
fn a_winner_is_applied_and_every_worktree_of_the_cohort_removed() {
    let d = delegation();
    let ids = race(&d);
    d.say(
        &ids[0],
        "parent",
        MessageKind::Result,
        "done",
        Some(&"d".repeat(40)),
    )
    .unwrap();
    d.finalize(&ids[0], super::service::Ending::Reported)
        .unwrap();

    let promoted = promote(&d, "/root/opt_a").unwrap();

    assert_eq!(promoted.winner_path, "/root/opt_a");
    assert_eq!(
        promoted.result_commit_sha,
        "d".repeat(40),
        "the commit its result brought"
    );
    assert_eq!(promoted.files_applied, 3);
    assert_eq!(promoted.worktrees_pruned, 2, "the winner's and the loser's");
    assert_eq!(
        *d.fakes.worktrees.promoted.lock().unwrap(),
        [format!("/tmp/rsi/{}", ids[0])]
    );
    assert_eq!(d.fakes.worktrees.pruned.lock().unwrap().len(), 2);
    assert_eq!(
        d.count("SELECT COUNT(*) FROM orchestration_workers WHERE promoted_at_ms IS NOT NULL"),
        1
    );
    assert_eq!(d.count("SELECT COUNT(*) FROM orchestration_workers WHERE isolation = 'worktree' AND worktree_cleaned_at_ms IS NULL"), 0);
    assert_eq!(
        d.count("SELECT COUNT(*) FROM worktree_write_leases"),
        0,
        "the cohort's leases and the chat's are free"
    );
    assert_eq!(
        d.count("SELECT COUNT(*) FROM worktree_write_lease_fences WHERE worktree_key LIKE 'wt_%'"),
        0
    );
    assert_eq!(
        d.count("SELECT COUNT(*) FROM orchestration_messages WHERE event = 'promoted'"),
        1
    );
    assert_eq!(
        d.text(&format!(
            "SELECT state FROM orchestration_workers WHERE id = '{}'",
            ids[1]
        )),
        "stopped",
        "the loser was running, so it was stopped first"
    );
}

#[test]
fn a_running_winner_is_stopped_and_its_end_state_recorded_before_it_is_applied() {
    let d = delegation();
    let ids = race(&d);

    let promoted = promote(&d, "/root/opt_b").unwrap();

    assert_eq!(
        *d.fakes.worktrees.snapshots.lock().unwrap(),
        ["/root/opt_b"]
    );
    assert_eq!(promoted.result_commit_sha, "c".repeat(40));
    assert_eq!(
        d.text(&format!(
            "SELECT result_commit_sha FROM orchestration_workers WHERE id = '{}'",
            ids[1]
        )),
        "c".repeat(40)
    );
    assert_eq!(d.count("SELECT COUNT(*) FROM orchestration_workers WHERE isolation = 'worktree' AND state = 'stopped'"), 2);
}

#[test]
fn promotion_waits_for_the_chats_lease_and_names_its_holder() {
    let d = delegation();
    race(&d);
    d.start(vec![writer("w1")]);
    let refusal = promote(&d, "/root/opt_a").unwrap_err();
    assert_eq!(refusal.code, "lease_held");
    assert_eq!(refusal.details["holderPath"], "/root/w1");
    assert_eq!(d.count("SELECT COUNT(*) FROM orchestration_workers WHERE isolation = 'worktree' AND state = 'stopped'"), 0, "nothing was stopped");
}

#[test]
fn only_the_root_may_promote_and_only_a_promotable_child_of_the_root() {
    let d = delegation();
    let ids = race(&d);
    d.make_lead(&d.swarm.a.id);
    let from_lead = d
        .service
        .promote("conv-worker-a", "/root/opt_a", NOW)
        .unwrap_err();
    assert_eq!(from_lead.code, "not_allowed");

    for bad in [
        "/root/a",
        "/root/nobody",
        "/root/a/leaf",
        "/root",
        "nonsense",
    ] {
        assert_eq!(
            promote(&d, bad).unwrap_err().code,
            "invalid_winner_path",
            "{bad}"
        );
    }
    d.say(
        &ids[0],
        "parent",
        MessageKind::Result,
        "done",
        Some(&"d".repeat(40)),
    )
    .unwrap();
    d.finalize(&ids[0], super::service::Ending::Reported)
        .unwrap();
    d.start(vec![role("r1", "reviewer")]);
    assert_eq!(
        promote(&d, "/root/r1").unwrap_err().code,
        "invalid_winner_path",
        "a shared worker has no worktree to promote"
    );
}

#[test]
fn a_winner_can_be_promoted_once() {
    let d = delegation();
    race(&d);
    promote(&d, "/root/opt_a").unwrap();
    assert_eq!(
        promote(&d, "/root/opt_a").unwrap_err().code,
        "already_promoted"
    );
    assert_eq!(
        promote(&d, "/root/opt_b").unwrap_err().code,
        "already_promoted",
        "one winner per cohort"
    );
}

#[test]
fn a_promotion_that_does_not_apply_changes_nothing_and_can_be_tried_again() {
    let d = delegation();
    race(&d);
    *d.fakes.worktrees.fail_promote.lock().unwrap() = Some(
        super::refusal::ServiceRefusal::new("promotion_conflict").with("detail", "src/lib.rs"),
    );

    let refusal = promote(&d, "/root/opt_a").unwrap_err();
    assert_eq!(refusal.code, "promotion_conflict");
    assert_eq!(
        d.count("SELECT COUNT(*) FROM orchestration_workers WHERE promoted_at_ms IS NOT NULL"),
        0
    );
    assert_eq!(d.count("SELECT COUNT(*) FROM orchestration_workers WHERE isolation = 'worktree' AND worktree_cleaned_at_ms IS NULL"), 2, "the worktrees are kept");
    assert_eq!(
        d.count("SELECT COUNT(*) FROM worktree_write_leases WHERE worktree_key = 'thread-1'"),
        0,
        "the chat's lease is given back"
    );
    assert!(d.fakes.worktrees.pruned.lock().unwrap().is_empty());

    d.service.reap_worktrees(NOW).unwrap();
    assert_eq!(
        d.count("SELECT COUNT(*) FROM orchestration_workers WHERE id = (SELECT id FROM orchestration_workers WHERE path = '/root/opt_a') AND worktree_cleaned_at_ms IS NULL"),
        1,
        "the stopped winner's worktree is kept across a reap so promotion can be retried"
    );

    *d.fakes.worktrees.fail_promote.lock().unwrap() = None;
    let promoted = promote(&d, "/root/opt_a").unwrap();
    assert_eq!(promoted.worktrees_pruned, 1);
    assert_eq!(
        d.count("SELECT COUNT(*) FROM orchestration_workers WHERE promoted_at_ms IS NOT NULL"),
        1
    );
}

#[test]
fn a_cohort_that_cannot_be_stopped_blocks_the_promotion() {
    let d = delegation();
    race(&d);
    *d.fakes.runtime.stuck.lock().unwrap() = true;

    let refusal = promote(&d, "/root/opt_a").unwrap_err();

    assert_eq!(refusal.code, "quiescence_unconfirmed");
    assert!(
        d.fakes.worktrees.promoted.lock().unwrap().is_empty(),
        "no file moved while a process may still write"
    );
    assert_eq!(
        d.count("SELECT COUNT(*) FROM worktree_write_leases WHERE worktree_key = 'thread-1'"),
        0
    );
}

#[test]
fn an_isolated_workers_result_is_committed_for_it_and_a_shared_workers_is_not() {
    let d = delegation();
    let racers = race(&d);
    let shared = d.start(vec![role("r1", "reviewer")]);

    d.say(&racers[0], "parent", MessageKind::Result, "done", None)
        .unwrap();
    d.say(&shared[0], "parent", MessageKind::Result, "done", None)
        .unwrap();

    assert_eq!(
        *d.fakes.worktrees.snapshots.lock().unwrap(),
        ["/root/opt_a"],
        "only the isolated worker's worktree is committed"
    );
    assert_eq!(
        d.text(&format!(
            "SELECT result_commit_sha FROM orchestration_workers WHERE id = '{}'",
            racers[0]
        )),
        "c".repeat(40)
    );
    d.say(&racers[0], "parent", MessageKind::Result, "done", None)
        .unwrap();
    assert_eq!(
        d.fakes.worktrees.snapshots.lock().unwrap().len(),
        1,
        "a repeat after it finished commits nothing more"
    );
}
