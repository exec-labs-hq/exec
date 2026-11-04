use super::{fixture::*, Bind, NOW};

#[test]
fn personal_reconcile_nested_unknown_coordinator_stops_running_and_prebind_descendants() {
    let s = nested(true);
    let report = boot(&s);
    assert!(
        report.retried.is_empty(),
        "descendants cannot outrun the accepted stop"
    );
    for worker in [&s.a.id, &s.leaf.id, &s.b.id] {
        assert_eq!(
            attempt(&s, worker),
            (1, "stopped".into(), Some("app_restart".into()), 1)
        );
    }
    let pending = s.store.pending_stop_operations().unwrap();
    assert_eq!(pending.len(), 1);
    assert!(pending[0]
        .targets
        .iter()
        .all(|target| target.generation == 1));
}

#[test]
fn personal_reconcile_nested_descendants_cannot_bind_generation_two_after_boot() {
    let s = nested(true);
    boot(&s);
    let results =
        [(&s.leaf.id, "leaf-chat"), (&s.b.id, "child-chat")].map(|(worker, conversation)| {
            s.store
                .orchestration_bind(worker, 2, conversation, None, None, NOW + 11)
                .unwrap()
        });
    assert_eq!(results, [Bind::Stale, Bind::Stale]);
}

#[test]
fn personal_reconcile_nested_closed_ancestor_retains_its_actual_stop_reason() {
    for reason in ["app_restart", "user_stopped", "agent_unavailable"] {
        let s = nested(true);
        {
            let db = s.store.lock_connection().unwrap();
            db.execute("UPDATE orchestration_workers SET state='stopped',children_closed_at_ms=?2 WHERE id=?1",(&s.a.id,NOW+1)).unwrap();
            db.execute("UPDATE orchestration_worker_attempts SET state='stopped',failure_code=?2,ended_at_ms=?3 WHERE worker_id=?1 AND generation=1",(&s.a.id,reason,NOW+1)).unwrap();
        }
        let report = boot(&s);
        assert!(report.retried.is_empty());
        for worker in [&s.leaf.id, &s.b.id] {
            assert_eq!(
                attempt(&s, worker),
                (1, "stopped".into(), Some(reason.into()), 1)
            );
        }
    }
}

#[test]
fn personal_reconcile_nested_project_retries_remain_unchanged() {
    let s = nested(false);
    let report = boot(&s);
    assert_eq!(report.retried.len(), 3);
    for worker in [&s.a.id, &s.leaf.id, &s.b.id] {
        assert_eq!(attempt(&s, worker), (2, "admitting".into(), None, 2));
    }
}

#[test]
fn personal_reconcile_nested_reverse_clock_stops_descendants_before_unknown_ancestor() {
    let s = nested(true);
    reverse_order(&s);
    let report = boot(&s);
    assert!(
        report.retried.is_empty(),
        "wall-clock order cannot permit a replacement"
    );
    for worker in [&s.a.id, &s.leaf.id, &s.b.id] {
        assert_eq!(
            attempt(&s, worker),
            (1, "stopped".into(), Some("app_restart".into()), 1)
        );
    }
}

#[test]
fn personal_reconcile_nested_reverse_clock_never_leaves_bindable_generation_two() {
    let s = nested(true);
    reverse_order(&s);
    boot(&s);
    let results =
        [(&s.leaf.id, "leaf-chat"), (&s.b.id, "child-chat")].map(|(worker, conversation)| {
            s.store
                .orchestration_bind(worker, 2, conversation, None, None, NOW + 11)
                .unwrap()
        });
    assert_eq!(results, [Bind::Stale, Bind::Stale]);
}

#[test]
fn personal_reconcile_nested_reverse_clock_keeps_healthy_readonly_and_virtual_root() {
    let s = nested(true);
    reverse_order(&s);
    {
        let db = s.store.lock_connection().unwrap();
        db.execute(
            "UPDATE orchestration_workers SET mutation_capability='read_only' WHERE id=?1",
            [&s.a.id],
        )
        .unwrap();
        db.execute(
            "UPDATE orchestration_worker_attempts SET may_have_mutated=0 WHERE worker_id=?1",
            [&s.a.id],
        )
        .unwrap();
        // An interactive virtual root can own a person's mutating work. Its
        // process loss is resumed normally, never treated as an uncertain child.
        db.execute(
            "UPDATE orchestration_workers SET mutation_capability='mutating' WHERE id=?1",
            [&s.root.id],
        )
        .unwrap();
        db.execute(
            "UPDATE orchestration_worker_attempts SET may_have_mutated=1 WHERE worker_id=?1",
            [&s.root.id],
        )
        .unwrap();
    }
    assert_eq!(
        boot(&s).retried,
        vec![
            (s.leaf.id.clone(), 2),
            (s.b.id.clone(), 2),
            (s.a.id.clone(), 2)
        ]
    );
}

#[test]
fn personal_reconcile_nested_reverse_clock_project_order_is_unchanged() {
    let s = nested(false);
    reverse_order(&s);
    assert_eq!(
        boot(&s).retried,
        vec![
            (s.leaf.id.clone(), 2),
            (s.b.id.clone(), 2),
            (s.a.id.clone(), 2)
        ]
    );
}

#[test]
fn personal_reconcile_exhausted_readonly_ancestor_keeps_child_first_descendants_terminal() {
    let s = exhausted_readonly(true);
    let report = boot(&s);
    assert!(
        report.retried.is_empty(),
        "an exhausted ancestor will not be replaced"
    );
    assert_eq!(
        attempt(&s, &s.a.id),
        (3, "failed".into(), Some("retries_exhausted".into()), 3)
    );
    for worker in [&s.leaf.id, &s.b.id] {
        assert_eq!(
            attempt(&s, worker),
            (1, "stopped".into(), Some("retries_exhausted".into()), 1)
        );
    }
}

#[test]
fn personal_reconcile_exhausted_readonly_ancestor_never_leaves_bindable_child_generation_two() {
    let s = exhausted_readonly(true);
    boot(&s);
    let results =
        [(&s.leaf.id, "leaf-chat"), (&s.b.id, "child-chat")].map(|(worker, conversation)| {
            s.store
                .orchestration_bind(worker, 2, conversation, None, None, NOW + 11)
                .unwrap()
        });
    assert_eq!(results, [Bind::Stale, Bind::Stale]);
}

#[test]
fn personal_reconcile_exhausted_readonly_project_keeps_existing_retry_policy() {
    let s = exhausted_readonly(false);
    assert_eq!(
        boot(&s).retried,
        vec![(s.leaf.id.clone(), 2), (s.b.id.clone(), 2)]
    );
    assert_eq!(
        attempt(&s, &s.a.id),
        (3, "failed".into(), Some("retries_exhausted".into()), 3)
    );
    for worker in [&s.leaf.id, &s.b.id] {
        assert_eq!(attempt(&s, worker), (2, "admitting".into(), None, 2));
    }
}

fn assert_final_readonly_retry(child_first: bool) {
    let s = readonly_retries(true, 1);
    if child_first {
        reverse_order(&s);
    }
    let report = boot(&s);
    let expected = if child_first {
        vec![
            (s.leaf.id.clone(), 2),
            (s.b.id.clone(), 2),
            (s.a.id.clone(), 3),
        ]
    } else {
        vec![
            (s.a.id.clone(), 3),
            (s.leaf.id.clone(), 2),
            (s.b.id.clone(), 2),
        ]
    };
    assert_eq!(report.retried, expected);
    assert!(report.ended.is_empty());
    assert_eq!(attempt(&s, &s.a.id), (3, "admitting".into(), None, 3));
    for (worker, conversation) in [(&s.leaf.id, "leaf-chat"), (&s.b.id, "child-chat")] {
        assert_eq!(attempt(&s, worker), (2, "admitting".into(), None, 2));
        assert!(matches!(
            s.store
                .orchestration_bind(worker, 2, conversation, None, None, NOW + 11)
                .unwrap(),
            Bind::Bound { .. }
        ));
    }
}

#[test]
fn personal_reconcile_final_readonly_retry_parent_first_keeps_descendants_eligible() {
    assert_final_readonly_retry(false);
}

#[test]
fn personal_reconcile_final_readonly_retry_child_first_keeps_descendants_eligible() {
    assert_final_readonly_retry(true);
}
