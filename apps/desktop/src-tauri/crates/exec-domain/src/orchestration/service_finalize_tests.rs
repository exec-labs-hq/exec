//! A worker ends: its parent is told, what it held is freed, and what waited for it starts.

use super::delegate::ReceiptState;
use super::message::MessageKind;
use super::service::Ending;
use super::service_delegate_fixture::{delegation, racer, role, writer};

#[test]
fn a_finished_writer_frees_the_pen_tells_its_parent_and_closes_its_gate() {
    let d = delegation();
    let ids = d.start(vec![writer("w1")]);
    d.say(&ids[0], "parent", MessageKind::Result, "r1", None)
        .unwrap();

    let done = d.finalize(&ids[0], Ending::Reported).unwrap();

    assert!(done.ended);
    assert_eq!(
        d.text(&format!(
            "SELECT state FROM orchestration_workers WHERE id = '{}'",
            ids[0]
        )),
        "completed"
    );
    assert_eq!(d.count("SELECT COUNT(*) FROM worktree_write_leases"), 0);
    assert_eq!(
        d.count(&format!("SELECT COUNT(*) FROM orchestration_messages WHERE event = 'settled' AND about_worker_id = '{}'", ids[0])),
        1
    );
    assert!(
        d.count(&format!(
            "SELECT children_closed_at_ms IS NOT NULL FROM orchestration_workers WHERE id = '{}'",
            ids[0]
        )) == 1
    );
}

#[test]
fn ending_happens_once() {
    let d = delegation();
    let ids = d.start(vec![role("r1", "reviewer")]);
    d.say(&ids[0], "parent", MessageKind::Result, "r1", None)
        .unwrap();
    assert!(d.finalize(&ids[0], Ending::Reported).unwrap().ended);
    assert!(
        !d.finalize(&ids[0], Ending::Failed("late")).unwrap().ended,
        "a late event changes nothing"
    );
    assert_eq!(
        d.text(&format!(
            "SELECT state FROM orchestration_workers WHERE id = '{}'",
            ids[0]
        )),
        "completed"
    );
    assert_eq!(
        d.count("SELECT COUNT(*) FROM orchestration_messages WHERE event = 'settled'"),
        1
    );
    assert_eq!(
        d.finalize("w_nobody", Ending::Reported).unwrap_err().code,
        "not_found"
    );
}

#[test]
fn a_reported_ending_needs_a_reported_result() {
    let d = delegation();
    let ids = d.start(vec![role("r1", "reviewer")]);
    assert_eq!(
        d.finalize(&ids[0], Ending::Reported).unwrap_err().code,
        "no_result"
    );
    assert!(
        d.finalize(&ids[0], Ending::Failed("provider_error"))
            .unwrap()
            .ended
    );
    assert_eq!(
        d.text(&format!(
            "SELECT failure_code FROM orchestration_worker_attempts WHERE worker_id = '{}'",
            ids[0]
        )),
        "provider_error"
    );
}

#[test]
fn the_next_writer_starts_when_the_pen_is_freed() {
    let d = delegation();
    let reply = d.delegate(vec![writer("w1"), writer("w2")]).unwrap();
    assert_eq!(reply.receipts[1].state, ReceiptState::Queued);
    d.bind(&reply.receipts[0].worker_id, true);

    d.finalize(
        &reply.receipts[0].worker_id,
        Ending::Stopped("user_stopped"),
    )
    .unwrap();

    let second = &reply.receipts[1].worker_id;
    assert_eq!(
        d.count(&format!(
            "SELECT COUNT(*) FROM orchestration_workers WHERE id = '{second}'"
        )),
        1,
        "queued writer started"
    );
    assert_eq!(
        d.count("SELECT COUNT(*) FROM orchestration_queued_requests"),
        0
    );
    assert_eq!(
        d.text("SELECT holder_worker_id FROM worktree_write_leases"),
        *second
    );
}

#[test]
fn a_dependent_starts_with_its_dependencys_result_frozen_on_it() {
    let d = delegation();
    let mut verify = role("verify", "reviewer");
    verify.depends_on = vec!["build".into()];
    let reply = d.delegate(vec![writer("build"), verify]).unwrap();
    let build = &reply.receipts[0].worker_id;
    d.bind(build, true);
    d.say(build, "parent", MessageKind::Result, "built", None)
        .unwrap();

    d.finalize(build, Ending::Reported).unwrap();

    let inputs =
        d.text("SELECT dependency_inputs_json FROM orchestration_workers WHERE name = 'verify'");
    assert!(
        inputs.contains("/root/build") && inputs.contains("Result built"),
        "{inputs}"
    );
    assert!(
        d.text("SELECT dependency_inputs_sha256 FROM orchestration_workers WHERE name = 'verify'")
            .len()
            == 64
    );
}

#[test]
fn a_dependent_of_a_failed_worker_can_never_run_and_says_why() {
    let d = delegation();
    let mut verify = role("verify", "reviewer");
    verify.depends_on = vec!["build".into()];
    let reply = d.delegate(vec![writer("build"), verify]).unwrap();
    d.bind(&reply.receipts[0].worker_id, true);

    d.finalize(
        &reply.receipts[0].worker_id,
        Ending::Failed("provider_error"),
    )
    .unwrap();

    assert_eq!(
        d.text("SELECT state FROM orchestration_workers WHERE name = 'verify'"),
        "failed"
    );
    assert_eq!(
        d.text("SELECT attempt.failure_code FROM orchestration_worker_attempts AS attempt JOIN orchestration_workers AS w ON w.id = attempt.worker_id WHERE w.name = 'verify'"),
        "dependency_failed"
    );
    assert_eq!(
        d.count(
            "SELECT COUNT(*) FROM orchestration_messages WHERE text LIKE '%dependency_failed%'"
        ),
        1
    );
    // A replay of the call reads the refusal back, and the item still counts against the budget.
    let mut again = role("verify", "reviewer");
    again.depends_on = vec!["build".into()];
    let replay = d.delegate(vec![writer("build"), again]).unwrap();
    assert_eq!(replay.receipts[1].state, ReceiptState::Refused);
    assert_eq!(
        replay.receipts[1].reason_code.as_deref(),
        Some("dependency_failed")
    );
    assert_eq!(replay.totals.run_budget_left, 98);
}

#[test]
fn what_a_stopped_worker_asked_is_closed_with_it() {
    let d = delegation();
    let ids = d.start(vec![role("r1", "reviewer")]);
    d.say(&ids[0], "parent", MessageKind::Question, "q1", None)
        .unwrap();
    assert_eq!(d.count("SELECT COUNT(*) FROM orchestration_messages WHERE kind = 'question' AND resolved_at_ms IS NULL"), 1);

    d.finalize(&ids[0], Ending::Stopped("user_stopped"))
        .unwrap();

    assert_eq!(
        d.text("SELECT resolution FROM orchestration_messages WHERE kind = 'question'"),
        "stopped"
    );
}

#[test]
fn a_failed_racer_is_removed_and_a_successful_one_waits_for_promotion() {
    let d = delegation();
    let ids = d.start(vec![racer("opt_a"), racer("opt_b")]);
    d.seed(&ids[0]);
    d.seed(&ids[1]);
    d.say(
        &ids[1],
        "parent",
        MessageKind::Result,
        "r1",
        Some(&"c".repeat(40)),
    )
    .unwrap();

    let failed = d
        .finalize(&ids[0], Ending::Failed("provider_error"))
        .unwrap();
    let kept = d.finalize(&ids[1], Ending::Reported).unwrap();

    assert_eq!(failed.pruned, 1);
    assert_eq!(kept.pruned, 0, "the winner candidate keeps its worktree");
    assert_eq!(
        *d.fakes.worktrees.pruned.lock().unwrap(),
        [format!("/tmp/rsi/{}", ids[0])]
    );
    assert_eq!(
        d.count(&format!(
            "SELECT worktree_cleaned_at_ms IS NOT NULL FROM orchestration_workers WHERE id = '{}'",
            ids[0]
        )),
        1
    );
    assert_eq!(
        d.count("SELECT COUNT(*) FROM worktree_write_leases"),
        0,
        "no lease outlives its worker"
    );
    // The freed place in the cohort can be used again; the kept one still holds its own.
    d.delegate(vec![racer("opt_c"), racer("opt_d"), racer("opt_e")])
        .unwrap();
    assert_eq!(
        d.delegate(vec![racer("opt_f")]).unwrap_err().code,
        "worktree_cohort_full"
    );
}

#[test]
fn a_worktree_that_cannot_be_removed_stays_recorded_and_is_retried() {
    let d = delegation();
    let ids = d.start(vec![racer("opt_a"), role("r1", "reviewer")]);
    d.seed(&ids[0]);
    *d.fakes.worktrees.fail_prune.lock().unwrap() = true;

    let first = d
        .finalize(&ids[0], Ending::Failed("provider_error"))
        .unwrap();
    assert_eq!((first.pruned, first.prune_failed), (0, 1));
    assert_eq!(
        d.count(&format!(
            "SELECT worktree_cleaned_at_ms IS NULL FROM orchestration_workers WHERE id = '{}'",
            ids[0]
        )),
        1
    );

    *d.fakes.worktrees.fail_prune.lock().unwrap() = false;
    let second = d
        .finalize(&ids[1], Ending::Failed("provider_error"))
        .unwrap();
    assert_eq!(second.pruned, 1, "the next ending removes it");
}
