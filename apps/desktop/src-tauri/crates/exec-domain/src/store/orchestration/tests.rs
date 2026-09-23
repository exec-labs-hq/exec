use rusqlite::params;

use super::super::Store;
use super::*;

const NOW: i64 = 1_700_000_000_000;

fn limits(max: i64, mutation: i64) -> AdmissionLimits {
    AdmissionLimits {
        max_active_workers: max,
        max_active_mutation_workers: mutation,
        delegation_enabled: true,
    }
}

/// A store with one account, one Project, one worktree, and one parent chat.
fn fixture() -> (Store, String, String, String) {
    let store = Store::open_in_memory().unwrap();
    {
        let guard = store.lock_connection().unwrap();
        guard
            .execute_batch(
                "INSERT INTO users(id, email, updated_at, last_seen_at)
                   VALUES('user-1', 'a@example.com', 1, 1);
                 INSERT INTO repositories(id, user_id, name, origin, path, base_branch,
                                          created_at, updated_at)
                   VALUES('repo-1', 'user-1', 'Exec', 'local', '/tmp/x', 'main', 1, 1);
                 INSERT INTO threads(id, repository_id, user_id, title, last_active,
                                     created_at, updated_at, branch, worktree_path)
                   VALUES('thread-1', 'repo-1', 'user-1', 'Auth refactor', 1, 1, 1,
                          'feature/auth', '/tmp/x-thread');
                 INSERT INTO conversations(id, thread_id, user_id, title, harness_id,
                                           title_source, created_at, updated_at)
                   VALUES('parent-1', 'thread-1', 'user-1', 'Auth refactor', 'codex',
                          'generated', 1, 1);",
            )
            .unwrap();
    }
    (
        store,
        "user-1".to_string(),
        "thread-1".to_string(),
        "parent-1".to_string(),
    )
}

#[allow(clippy::too_many_arguments)]
fn admit(
    store: &Store,
    user: &str,
    thread: &str,
    parent: &str,
    mutation: MutationCapability,
    planner: bool,
    limits: AdmissionLimits,
) -> AdmissionOutcome {
    store
        .admit_worker(&AdmitWorker {
            user_id: user,
            thread_id: thread,
            parent_conversation_id: parent,
            role_id: "role_test",
            role_name: "Tester",
            mutation_capability: mutation,
            planner_capability: planner,
            candidate_position: 0,
            interface_mode: InterfaceMode::Managed,
            harness_id: "codex",
            model_id: None,
            model_effort: None,
            title: "Find the callers",
            task: "Find every caller of the auth helper.",
            exec_task_id: None,
            delegation_receipt_id: None,
            limits,
            now_ms: NOW,
        })
        .unwrap()
}

#[test]
fn a_read_only_worker_is_admitted_and_takes_no_write_lease() {
    let (store, user, thread, parent) = fixture();
    let outcome = admit(
        &store,
        &user,
        &thread,
        &parent,
        MutationCapability::ReadOnly,
        false,
        limits(4, 1),
    );
    let AdmissionOutcome::Admitted(admission) = outcome else {
        panic!("a read-only worker must be admitted");
    };
    assert!(admission.lease_fence.is_none());
    let run = store
        .thread_orchestration(&user, &thread, NOW)
        .unwrap()
        .expect("the run is visible immediately");
    assert_eq!(run.workers.len(), 1);
    assert_eq!(run.workers[0].liveness, WorkerLiveness::Starting);
    assert!(!run.workers[0].holds_write_lease);
}

#[test]
fn worker_projection_preserves_the_selected_model_effort() {
    let (store, user, thread, parent) = fixture();
    store
        .admit_worker(&AdmitWorker {
            user_id: &user,
            thread_id: &thread,
            parent_conversation_id: &parent,
            role_id: "role_test",
            role_name: "Tester",
            mutation_capability: MutationCapability::ReadOnly,
            planner_capability: false,
            candidate_position: 0,
            interface_mode: InterfaceMode::Managed,
            harness_id: "codex",
            model_id: Some("gpt-5.6-luna"),
            model_effort: Some("medium"),
            title: "Inspect",
            task: "Inspect the change.",
            exec_task_id: None,
            delegation_receipt_id: None,
            limits: limits(4, 1),
            now_ms: NOW,
        })
        .unwrap();

    let run = store
        .thread_orchestration(&user, &thread, NOW)
        .unwrap()
        .expect("worker is visible");
    assert_eq!(run.workers[0].model_effort.as_deref(), Some("medium"));
}

#[test]
fn refused_delegation_has_a_durable_parent_receipt_without_a_worker() {
    let (store, user, thread, parent) = fixture();
    let receipt = store
        .create_delegation_receipt(&DelegationReceiptRequest {
            user_id: &user,
            thread_id: &thread,
            parent_conversation_id: &parent,
            role_id: "builtin_implementer",
            task: "Assess the configured agent.",
            idempotency_key: Some("disabled-implementer"),
            now_ms: NOW,
        })
        .expect("receipt is recorded before admission")
        .receipt;
    store
        .refuse_delegation_receipt(
            &receipt.id,
            "agent_disabled",
            "Enable a coding agent in Settings and try again.",
            NOW,
        )
        .expect("refusal is retained");

    let run = store
        .thread_orchestration(&user, &thread, NOW)
        .unwrap()
        .expect("a refused request remains visible to the parent");
    assert!(run.workers.is_empty(), "a refusal must not invent a worker");
    assert_eq!(run.receipts.len(), 1);
    assert_eq!(run.receipts[0].state, DelegationReceiptState::Refused);
    assert_eq!(
        run.receipts[0].failure_code.as_deref(),
        Some("agent_disabled")
    );
}

#[test]
fn a_terminal_worker_derives_its_phase_from_its_activity_fact() {
    let (store, user, thread, parent) = fixture();
    let AdmissionOutcome::Admitted(admission) = store
        .admit_worker(&AdmitWorker {
            user_id: &user,
            thread_id: &thread,
            parent_conversation_id: &parent,
            role_id: "role_test",
            role_name: "Tester",
            mutation_capability: MutationCapability::ReadOnly,
            planner_capability: false,
            candidate_position: 0,
            interface_mode: InterfaceMode::Terminal,
            harness_id: "codex",
            model_id: None,
            model_effort: None,
            title: "Investigate",
            task: "Investigate the failing test.",
            exec_task_id: None,
            delegation_receipt_id: None,
            limits: limits(4, 1),
            now_ms: NOW,
        })
        .unwrap()
    else {
        panic!("a read-only terminal worker must be admitted");
    };
    store
        .bind_worker_attempt(&admission.worker_id, 1, None, Some("slot-1"), NOW)
        .unwrap();

    let liveness = |now: i64| {
        store
            .thread_orchestration(&user, &thread, now)
            .unwrap()
            .unwrap()
            .workers[0]
            .liveness
    };

    // A permission prompt asks for the parent; an idle composer means the
    // turn settled and the result is in the worker's own tab.
    assert!(store
        .record_terminal_activity(&admission.worker_id, 1, "waiting_input", NOW)
        .unwrap());
    assert_eq!(liveness(NOW), WorkerLiveness::NeedsParent);
    assert!(store
        .record_terminal_activity(&admission.worker_id, 1, "idle", NOW)
        .unwrap());
    assert_eq!(liveness(NOW), WorkerLiveness::Ready);

    // Silence while working is only ever Quiet, never Stopped.
    assert!(store
        .record_terminal_activity(&admission.worker_id, 1, "working", NOW)
        .unwrap());
    assert_eq!(liveness(NOW), WorkerLiveness::Working);
    assert_eq!(liveness(NOW + QUIET_AFTER_MS + 1), WorkerLiveness::Quiet);

    // A settled attempt no longer accepts activity: a late signal is ignored.
    assert!(store
        .settle_worker_attempt(&admission.worker_id, 1, "succeeded", None, NOW)
        .unwrap());
    assert!(!store
        .record_terminal_activity(&admission.worker_id, 1, "working", NOW)
        .unwrap());
    assert_eq!(liveness(NOW), WorkerLiveness::Ready);
}

#[test]
fn a_terminal_worker_retains_its_latest_explicit_report_after_its_pty_exits() {
    let (store, user, thread, parent) = fixture();
    let AdmissionOutcome::Admitted(admission) = admit(
        &store,
        &user,
        &thread,
        &parent,
        MutationCapability::ReadOnly,
        false,
        limits(4, 1),
    ) else {
        panic!("a terminal worker must be admitted");
    };
    store
        .record_worker_report(
            ReportInput {
                worker_id: &admission.worker_id,
                generation: 1,
                request_id: "report-1",
                summary: "The dependency graph has no cycles.",
                kind: ReportKind::Final,
                artifacts_json: "[]",
            },
            NOW,
        )
        .unwrap();
    store
        .settle_worker_attempt(&admission.worker_id, 1, "succeeded", None, NOW + 1)
        .unwrap();

    let run = store
        .thread_orchestration(&user, &thread, NOW + 1)
        .unwrap()
        .expect("settled workers remain inspectable");
    assert_eq!(
        run.workers[0].latest_report.as_deref(),
        Some("The dependency graph has no cycles."),
    );
}

#[test]
fn a_mutating_worker_needs_a_plan_decision_first() {
    let (store, user, thread, parent) = fixture();
    let outcome = admit(
        &store,
        &user,
        &thread,
        &parent,
        MutationCapability::Mutating,
        false,
        limits(4, 1),
    );
    let AdmissionOutcome::Refused(reason) = outcome else {
        panic!("a broad implementation must not start unplanned");
    };
    assert_eq!(reason, AdmissionRefusal::PlanDecisionRequired);

    // A Planner may run without one: producing the plan is its whole job.
    let AdmissionOutcome::Admitted(planner_admission) = admit(
        &store,
        &user,
        &thread,
        &parent,
        MutationCapability::Mutating,
        true,
        limits(4, 1),
    ) else {
        panic!("a Planner must be admitted");
    };
    assert_eq!(planner_admission.lease_fence, Some(1));
}

#[test]
fn only_one_worker_may_hold_the_worktree_write_lease() {
    let (store, user, thread, parent) = fixture();
    let AdmissionOutcome::Admitted(first) = admit(
        &store,
        &user,
        &thread,
        &parent,
        MutationCapability::Mutating,
        true,
        limits(4, 2),
    ) else {
        panic!("the first writer must be admitted");
    };
    let AdmissionOutcome::Refused(reason) = admit(
        &store,
        &user,
        &thread,
        &parent,
        MutationCapability::Mutating,
        true,
        limits(4, 2),
    ) else {
        panic!("a second writer must be refused");
    };
    assert_eq!(reason, AdmissionRefusal::WriteLeaseHeld);

    // Releasing it hands the next writer a strictly higher fence, so a late
    // transition from the first holder can never look current.
    store
        .settle_worker_attempt(&first.worker_id, 1, "stopped", Some("user_stopped"), NOW)
        .unwrap();
    let AdmissionOutcome::Admitted(second) = admit(
        &store,
        &user,
        &thread,
        &parent,
        MutationCapability::Mutating,
        true,
        limits(4, 2),
    ) else {
        panic!("the lease must be reusable once released");
    };
    assert_eq!(second.lease_fence, Some(2));
}

#[test]
fn an_attempt_settles_exactly_once() {
    let (store, user, thread, parent) = fixture();
    let AdmissionOutcome::Admitted(admission) = admit(
        &store,
        &user,
        &thread,
        &parent,
        MutationCapability::ReadOnly,
        false,
        limits(4, 1),
    ) else {
        panic!("admitted");
    };
    assert!(store
        .settle_worker_attempt(&admission.worker_id, 1, "succeeded", None, NOW)
        .unwrap());
    // A late duplicate terminal event changes nothing.
    assert!(!store
        .settle_worker_attempt(&admission.worker_id, 1, "failed", Some("late"), NOW)
        .unwrap());
    let run = store
        .thread_orchestration(&user, &thread, NOW)
        .unwrap()
        .unwrap();
    assert_eq!(run.workers[0].liveness, WorkerLiveness::Ready);
    assert_eq!(run.workers[0].failure_code, None);
}

#[test]
fn a_stale_generation_cannot_settle_its_replacement() {
    let (store, user, thread, parent) = fixture();
    let AdmissionOutcome::Admitted(first) = admit(
        &store,
        &user,
        &thread,
        &parent,
        MutationCapability::ReadOnly,
        false,
        limits(4, 1),
    ) else {
        panic!("admitted");
    };
    store
        .settle_worker_attempt(&first.worker_id, 1, "failed", Some("provider_error"), NOW)
        .unwrap();
    let AdmissionOutcome::Admitted(second) = store
        .admit_retry(
            &user,
            &first.worker_id,
            1,
            InterfaceMode::Managed,
            "claude_code",
            Some("sonnet"),
            None,
            limits(4, 1),
            NOW + 1,
        )
        .unwrap()
    else {
        panic!("a replacement attempt must be admitted");
    };
    assert_eq!(second.generation, 2);

    // The dead attempt's late event names generation 1 and is ignored.
    assert!(!store
        .settle_worker_attempt(&first.worker_id, 1, "stopped", Some("stale"), NOW + 2)
        .unwrap());
    let run = store
        .thread_orchestration(&user, &thread, NOW + 2)
        .unwrap()
        .unwrap();
    assert_eq!(run.workers[0].generation, 2);
    assert_eq!(run.workers[0].liveness, WorkerLiveness::Starting);
    assert_eq!(run.workers[0].harness_id, "claude_code");
}

#[test]
fn a_binding_marks_a_mutating_worker_as_possibly_having_written() {
    let (store, user, thread, parent) = fixture();
    let AdmissionOutcome::Admitted(admission) = admit(
        &store,
        &user,
        &thread,
        &parent,
        MutationCapability::Mutating,
        true,
        limits(4, 1),
    ) else {
        panic!("admitted");
    };
    {
        let guard = store.lock_connection().unwrap();
        guard
            .execute(
                "INSERT INTO conversations(id, thread_id, user_id, title, harness_id,
                                           title_source, state, created_at, updated_at)
                 VALUES('child-1', 'thread-1', 'user-1', 'Planner', 'codex', 'generated',
                        'working', 1, ?1)",
                params![NOW / 1000],
            )
            .unwrap();
    }
    store
        .bind_worker_attempt(&admission.worker_id, 1, Some("child-1"), None, NOW)
        .unwrap();
    let run = store
        .thread_orchestration(&user, &thread, NOW)
        .unwrap()
        .unwrap();
    assert!(run.workers[0].may_have_mutated, "a writer may have written");
    assert_eq!(run.workers[0].liveness, WorkerLiveness::Working);
    assert_eq!(run.workers[0].conversation_id.as_deref(), Some("child-1"));
}

#[test]
fn a_quiet_worker_is_never_reported_as_stopped() {
    let (store, user, thread, parent) = fixture();
    let AdmissionOutcome::Admitted(admission) = admit(
        &store,
        &user,
        &thread,
        &parent,
        MutationCapability::ReadOnly,
        false,
        limits(4, 1),
    ) else {
        panic!("admitted");
    };
    {
        let guard = store.lock_connection().unwrap();
        guard
            .execute(
                "INSERT INTO conversations(id, thread_id, user_id, title, harness_id,
                                           title_source, state, created_at, updated_at)
                 VALUES('child-1', 'thread-1', 'user-1', 'Reviewer', 'codex', 'generated',
                        'working', 1, ?1)",
                params![NOW / 1000],
            )
            .unwrap();
    }
    store
        .bind_worker_attempt(&admission.worker_id, 1, Some("child-1"), None, NOW)
        .unwrap();
    let later = NOW + QUIET_AFTER_MS + 1_000;
    let run = store
        .thread_orchestration(&user, &thread, later)
        .unwrap()
        .unwrap();
    assert_eq!(run.workers[0].liveness, WorkerLiveness::Quiet);
}

#[test]
fn a_restart_stops_every_stranded_attempt_and_frees_the_lease() {
    let (store, user, thread, parent) = fixture();
    let AdmissionOutcome::Admitted(admission) = admit(
        &store,
        &user,
        &thread,
        &parent,
        MutationCapability::Mutating,
        true,
        limits(4, 1),
    ) else {
        panic!("admitted");
    };
    store
        .bind_worker_attempt(&admission.worker_id, 1, None, None, NOW)
        .unwrap();
    assert_eq!(
        store.reconcile_orchestration_on_startup(NOW + 5).unwrap(),
        1
    );
    let run = store
        .thread_orchestration(&user, &thread, NOW + 5)
        .unwrap()
        .unwrap();
    assert_eq!(run.workers[0].liveness, WorkerLiveness::Stopped);
    assert_eq!(run.workers[0].failure_code.as_deref(), Some("app_restart"));
    assert!(
        run.workers[0].may_have_mutated,
        "changes are not assumed away"
    );
    assert!(!run.workers[0].holds_write_lease);
}

#[test]
fn a_run_is_only_acknowledged_once_nothing_is_running() {
    let (store, user, thread, parent) = fixture();
    let AdmissionOutcome::Admitted(admission) = admit(
        &store,
        &user,
        &thread,
        &parent,
        MutationCapability::ReadOnly,
        false,
        limits(4, 1),
    ) else {
        panic!("admitted");
    };
    let run = store
        .thread_orchestration(&user, &thread, NOW)
        .unwrap()
        .unwrap();
    assert!(!store.acknowledge_run(&user, &run.run_id, NOW).unwrap());
    store
        .settle_worker_attempt(&admission.worker_id, 1, "succeeded", None, NOW)
        .unwrap();
    assert!(store.acknowledge_run(&user, &run.run_id, NOW + 1).unwrap());
    assert!(store
        .thread_orchestration(&user, &thread, NOW + 1)
        .unwrap()
        .is_none());
}

#[test]
fn the_worker_limit_is_enforced_from_the_passed_policy() {
    let (store, user, thread, parent) = fixture();
    assert!(matches!(
        admit(
            &store,
            &user,
            &thread,
            &parent,
            MutationCapability::ReadOnly,
            false,
            limits(1, 1),
        ),
        AdmissionOutcome::Admitted(_)
    ));
    assert!(matches!(
        admit(
            &store,
            &user,
            &thread,
            &parent,
            MutationCapability::ReadOnly,
            false,
            limits(1, 1),
        ),
        AdmissionOutcome::Refused(AdmissionRefusal::WorkerLimit)
    ));
}

#[test]
fn an_out_of_range_limit_is_clamped_not_trusted() {
    let (store, user, thread, parent) = fixture();
    // A caller that somehow asks for 999 cannot widen the real ceiling, which
    // is bounded by what this machine can carry.
    for _ in 0..machine_active_workers_ceiling() {
        assert!(matches!(
            admit(
                &store,
                &user,
                &thread,
                &parent,
                MutationCapability::ReadOnly,
                false,
                limits(999, 1),
            ),
            AdmissionOutcome::Admitted(_)
        ));
    }
    assert!(matches!(
        admit(
            &store,
            &user,
            &thread,
            &parent,
            MutationCapability::ReadOnly,
            false,
            limits(999, 1),
        ),
        AdmissionOutcome::Refused(AdmissionRefusal::WorkerLimit)
    ));
}

#[test]
fn delegation_can_be_turned_off_entirely() {
    let (store, user, thread, parent) = fixture();
    let off = AdmissionLimits {
        max_active_workers: 4,
        max_active_mutation_workers: 1,
        delegation_enabled: false,
    };
    assert!(matches!(
        admit(
            &store,
            &user,
            &thread,
            &parent,
            MutationCapability::ReadOnly,
            false,
            off,
        ),
        AdmissionOutcome::Refused(AdmissionRefusal::DelegationDisabled)
    ));
}

#[test]
fn a_plan_decision_unblocks_an_implementer() {
    let (store, user, thread, parent) = fixture();
    let AdmissionOutcome::Admitted(first) = admit(
        &store,
        &user,
        &thread,
        &parent,
        MutationCapability::Mutating,
        true,
        limits(4, 1),
    ) else {
        panic!("admitted");
    };
    store
        .settle_worker_attempt(&first.worker_id, 1, "succeeded", None, NOW)
        .unwrap();
    store
        .record_plan_decision(
            &user,
            &first.run_id,
            Some("plan-1"),
            "confirmed",
            "parent",
            None,
            NOW,
        )
        .unwrap();
    assert!(matches!(
        admit(
            &store,
            &user,
            &thread,
            &parent,
            MutationCapability::Mutating,
            false,
            limits(4, 1),
        ),
        AdmissionOutcome::Admitted(_)
    ));
}

#[test]
fn worker_scope_exposes_model_effort_from_active_attempt() {
    let (store, user, thread, parent) = fixture();
    let outcome = store
        .admit_worker(&AdmitWorker {
            user_id: &user,
            thread_id: &thread,
            parent_conversation_id: &parent,
            role_id: "role_test",
            role_name: "Tester",
            mutation_capability: MutationCapability::ReadOnly,
            planner_capability: false,
            candidate_position: 0,
            interface_mode: InterfaceMode::Managed,
            harness_id: "claude_code",
            model_id: Some("claude-3-7-sonnet"),
            model_effort: Some("low"),
            title: "Tester with effort",
            task: "Verify effort",
            exec_task_id: None,
            delegation_receipt_id: None,
            limits: limits(4, 1),
            now_ms: NOW,
        })
        .unwrap();
    let AdmissionOutcome::Admitted(admission) = outcome else {
        panic!("worker must be admitted");
    };

    let scope = store
        .worker_scope(&user, &admission.worker_id)
        .unwrap()
        .expect("worker scope must exist");

    assert_eq!(scope.model_effort.as_deref(), Some("low"));
}
