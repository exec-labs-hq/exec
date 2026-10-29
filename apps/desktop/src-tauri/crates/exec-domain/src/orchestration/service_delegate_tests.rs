//! `orchestration_delegate`: admission, replay, dependencies, windows, and capacity.

use super::delegate::ReceiptState;
use super::service_delegate_fixture::{adhoc, delegation, role, writer};

#[test]
fn a_read_only_role_starts_at_once_with_a_receipt_a_worker_and_a_notice() {
    let d = delegation();
    let reply = d.delegate(vec![role("scan", "investigator")]).unwrap();

    let receipt = &reply.receipts[0];
    assert_eq!(
        (receipt.name.as_str(), receipt.path.as_str(), receipt.state),
        ("scan", "/root/scan", ReceiptState::Starting)
    );
    assert_eq!(receipt.role_name, "Researcher");
    assert_eq!(receipt.role_source, "builtin");
    assert_eq!(receipt.worktree_id, None);
    assert_eq!(
        (
            reply.totals.accepted,
            reply.totals.running,
            reply.totals.queued
        ),
        (1, 1, 0)
    );
    assert_eq!(reply.totals.run_budget_left, 99);
    assert!(!reply.lease_released);
    assert_eq!(
        d.count("SELECT COUNT(*) FROM orchestration_worker_attempts WHERE worker_id LIKE 'w_%' AND state = 'admitting'"),
        1
    );
    assert_eq!(
        d.count("SELECT COUNT(*) FROM orchestration_queued_requests"),
        0
    );
    assert_eq!(
        d.count("SELECT COUNT(*) FROM worktree_write_leases"),
        0,
        "a reader holds no lease"
    );
    assert_eq!(
        d.count("SELECT COUNT(*) FROM orchestration_messages WHERE event = 'started'"),
        1,
        "the parent is told"
    );
}

#[test]
fn an_exact_repeat_creates_nothing_even_if_the_role_is_gone_and_a_changed_request_is_a_conflict() {
    let d = delegation();
    let first = d.delegate(vec![role("scan", "investigator")]).unwrap();
    d.sources.set(|s| s.delegation_enabled = false);
    let again = d.delegate(vec![role("scan", "investigator")]).unwrap();
    assert_eq!(
        again.receipts, first.receipts,
        "no role lookup, so nothing can have changed"
    );
    assert_eq!(
        d.count("SELECT COUNT(*) FROM orchestration_workers WHERE path = '/root/scan'"),
        1
    );
    assert_eq!(
        again.totals.run_budget_left, 99,
        "a replay is not charged again"
    );

    let mut changed = role("scan_again", "investigator");
    changed.key = Some("fixed".into());
    d.sources.set(|s| s.delegation_enabled = true);
    d.delegate(vec![changed.clone()]).unwrap();
    changed.task = "Something else entirely.".into();
    let refusal = d.delegate(vec![changed]).unwrap_err();
    assert_eq!(refusal.code, "conflict");
}

#[test]
fn a_call_is_all_or_nothing() {
    let d = delegation();
    assert_eq!(
        d.code(vec![
            role("ok", "investigator"),
            role("bad", "no_such_role")
        ]),
        "unknown_role"
    );
    assert_eq!(
        d.count("SELECT COUNT(*) FROM orchestration_workers WHERE name = 'ok'"),
        0
    );
    assert_eq!(
        d.count("SELECT COUNT(*) FROM orchestration_queued_requests"),
        0
    );

    d.sources.set(|s| s.delegation_enabled = false);
    assert_eq!(
        d.code(vec![role("ok", "investigator")]),
        "delegation_disabled"
    );
}

#[test]
fn a_sibling_that_is_not_done_blocks_its_dependent_by_name() {
    let d = delegation();
    let mut second = role("verify", "reviewer");
    second.depends_on = vec!["build".into()];
    let reply = d.delegate(vec![writer("build"), second]).unwrap();

    assert_eq!(reply.receipts[0].state, ReceiptState::Starting);
    let blocked = &reply.receipts[1];
    assert_eq!(blocked.state, ReceiptState::Blocked);
    assert_eq!(blocked.reason_code.as_deref(), Some("dependency_pending"));
    assert_eq!(blocked.waiting_on.as_deref(), Some("/root/build"));
    assert_eq!(blocked.queue_position, Some(1));
    assert_eq!((reply.totals.running, reply.totals.blocked), (1, 1));
}

#[test]
fn names_and_dependencies_are_checked_before_anything_is_created() {
    let d = delegation();
    let mut cyc_a = role("a1", "investigator");
    cyc_a.depends_on = vec!["b1".into()];
    let mut cyc_b = role("b1", "investigator");
    cyc_b.depends_on = vec!["a1".into()];
    assert_eq!(d.code(vec![cyc_a, cyc_b]), "cycle");
    let mut lost = role("c1", "investigator");
    lost.depends_on = vec!["ghost".into()];
    assert_eq!(d.code(vec![lost]), "unknown_dependency");
    assert_eq!(
        d.code(vec![role("dup", "investigator"), role("dup", "reviewer")]),
        "duplicate_name"
    );
    d.delegate(vec![role("taken", "investigator")]).unwrap();
    let mut other = role("taken", "reviewer");
    other.task = "Different.".into();
    assert_eq!(
        d.code(vec![other]),
        "duplicate_name",
        "a settled name is not reused"
    );
    assert_eq!(
        d.count("SELECT COUNT(*) FROM orchestration_workers WHERE path LIKE '/root/%'") - 3,
        1
    );
}

#[test]
fn an_adhoc_worker_is_admitted_like_a_role_with_its_own_source() {
    let d = delegation();
    let reply = d.delegate(vec![adhoc("probe", "read_only")]).unwrap();
    assert_eq!(reply.receipts[0].role_source, "adhoc");
    assert_eq!(reply.receipts[0].state, ReceiptState::Starting);
    let stored: String = d
        .swarm
        .store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT role_snapshot_json FROM orchestration_workers WHERE name = 'probe'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert!(stored.contains("\"source\":\"adhoc\""));
}

#[test]
fn a_parent_that_asks_for_a_window_runs_that_many_children_and_queues_the_rest() {
    let d = delegation();
    let items = vec![
        role("r1", "reviewer"),
        role("r2", "reviewer"),
        role("r3", "reviewer"),
    ];
    // The fixture's two workers already run under the root, so a window of three leaves one place.
    let reply = d
        .delegate_from(
            super::service_delegate_fixture::ROOT_CONVERSATION,
            items,
            Some(3),
        )
        .unwrap();
    let states: Vec<_> = reply.receipts.iter().map(|r| r.state).collect();
    assert_eq!(
        states,
        [
            ReceiptState::Starting,
            ReceiptState::Queued,
            ReceiptState::Queued
        ]
    );
    assert_eq!(
        reply.receipts[1].reason_code.as_deref(),
        Some("parent_window_full")
    );
    assert_eq!(reply.receipts[1].queue_position, Some(1));
    assert_eq!(reply.receipts[2].queue_position, Some(2));
    assert_eq!(
        d.count("SELECT max_active FROM orchestration_workers WHERE path = '/root'"),
        3
    );
    let bad = d.delegate_from(
        super::service_delegate_fixture::ROOT_CONVERSATION,
        vec![role("x1", "reviewer")],
        Some(17),
    );
    assert_eq!(bad.unwrap_err().details["field"], "window");
}

#[test]
fn machine_capacity_queues_without_naming_a_reason() {
    let d = delegation();
    d.sources.set(|s| s.machine_running_ceiling = 1);
    let reply = d
        .delegate(vec![role("r1", "reviewer"), role("r2", "reviewer")])
        .unwrap();
    assert_eq!(reply.receipts[1].state, ReceiptState::Queued);
    assert_eq!(reply.receipts[1].reason_code, None);
}

#[test]
fn argument_shapes_are_checked_and_named() {
    let d = delegation();
    assert_eq!(d.delegate(vec![]).unwrap_err().details["field"], "items");
    let many: Vec<_> = (0..65)
        .map(|n| role(&format!("r{n}"), "reviewer"))
        .collect();
    assert_eq!(d.delegate(many).unwrap_err().details["field"], "items");
    let mut empty_task = role("x1", "reviewer");
    empty_task.task = "  ".into();
    assert_eq!(
        d.delegate(vec![empty_task]).unwrap_err().details["field"],
        "task"
    );
}
