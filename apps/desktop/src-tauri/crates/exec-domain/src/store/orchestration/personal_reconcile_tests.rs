use super::Reconciled;
use crate::orchestration::message::MessageKind;
use crate::store::orchestration::message_fixture::NOW;
use crate::store::orchestration::Bind;

#[path = "personal_reconcile_fixture.rs"]
mod fixture;
use fixture::*;

#[path = "personal_reconcile_nested_tests.rs"]
mod nested;

#[test]
fn personal_reconcile_preserves_unknown_mutation_without_a_new_attempt_after_boot() {
    let s = live(true, true);
    assert!(current(&s).3);
    let report = boot(&s);
    assert!(report.retried.is_empty());
    assert_eq!(report.ended, vec![(s.a.id.clone(), "stopped")]);
    assert_eq!(
        current(&s),
        (1, "stopped".into(), Some("app_restart".into()), true)
    );
    let db = s.store.lock_connection().unwrap();
    let attempts: i64 = db
        .query_row(
            "SELECT COUNT(*) FROM orchestration_worker_attempts WHERE worker_id=?1",
            [&s.a.id],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(attempts, 1);
    let notice:i64=db.query_row("SELECT COUNT(*) FROM orchestration_messages WHERE about_worker_id=?1 AND event='settled' AND idempotency_key=?2",
        (&s.a.id,format!("settled:{}:1",s.a.id)),|r|r.get(0)).unwrap();
    assert_eq!(notice, 1);
}

#[test]
fn personal_reconcile_root_stop_cascade_cannot_leave_a_rebindable_unknown_writer() {
    let s = live(true, true);
    boot(&s);
    // A queued stop normally runs on the next timer tick. The runtime also has
    // direct wake-engine ticks, so T5 must not find a replacement in that window.
    let bind = s
        .store
        .orchestration_bind(&s.a.id, 2, "child-chat", None, None, NOW + 11)
        .unwrap();
    assert_eq!(bind, Bind::Stale);
}

#[test]
fn personal_reconcile_keeps_project_and_read_only_retry_policy() {
    for (personal, mutating) in [(false, true), (false, false), (true, false)] {
        let s = live(personal, mutating);
        let report = boot(&s);
        assert_eq!(report.retried, vec![(s.a.id.clone(), 2)]);
        assert_eq!(current(&s), (2, "admitting".into(), None, false));
    }
}

#[test]
fn personal_reconcile_committed_report_and_accepted_stop_keep_existing_settlement() {
    for reported in [false, true] {
        let s = live(true, true);
        if reported {
            s.insert(&s.message(
                &s.a,
                &s.root,
                MessageKind::Result,
                "Finished already",
                "reported",
            ));
        }
        s.store
            .lock_connection()
            .unwrap()
            .execute(
                "UPDATE orchestration_workers SET turn_phase='settling' WHERE id=?1",
                [&s.a.id],
            )
            .unwrap();
        let report = boot(&s);
        assert!(report.retried.is_empty());
        let (state, code) = if reported {
            ("succeeded", None)
        } else {
            ("stopped", Some("user_stopped".into()))
        };
        assert_eq!(current(&s), (1, state.into(), code, true));
    }
}

#[test]
fn personal_reconcile_ready_root_reopens_same_run_and_identity_with_a_fresh_grant() {
    use crate::orchestration::types::OrchestrationAccess;
    use crate::store::mcp_capabilities::CapabilityGrant;
    use crate::store::orchestration::ControlRunRequest;
    let s = live(true, true);
    // This is an established ready chat, not failed-first-start compensation.
    s.store.lock_connection().unwrap().execute(
        "UPDATE conversations SET native_session_id='existing-native-id',adapter_version='test',state='idle' WHERE id='conversation-1'",[],
    ).unwrap();
    let grant = CapabilityGrant {
        run_id: Some(s.run_id.clone()),
        orchestration: OrchestrationAccess::Delegate,
        deadline_at_ms: NOW + 60_000,
    };
    let old = s
        .store
        .issue_conversation_capability("user-1", "thread-1", "conversation-1", &grant, NOW + 2)
        .unwrap();
    boot(&s);
    let (phase,run_closed,root_closed):(String,bool,bool)=s.store.lock_connection().unwrap().query_row(
        "SELECT run.phase,run.children_closed_at_ms IS NOT NULL,root.children_closed_at_ms IS NOT NULL
         FROM runs run JOIN orchestration_workers root ON root.run_id=run.id AND root.parent_worker_id IS NULL WHERE run.id=?1",
        [&s.run_id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?)),
    ).unwrap();
    assert_eq!(
        (phase.as_str(), run_closed, root_closed),
        ("running", false, false)
    );
    // Same ledger path used by serialized normal resume before issuing its grant.
    let restored = s
        .store
        .ensure_control_run(ControlRunRequest {
            user_id: "user-1",
            thread_id: "thread-1",
            conversation_id: "conversation-1",
            objective: "Chat",
            now_ms: NOW + 11,
        })
        .unwrap();
    assert_eq!(
        (&restored.run_id, &restored.worker_id, restored.generation),
        (&s.run_id, &s.root.id, 1)
    );
    let fresh = s
        .store
        .issue_conversation_capability("user-1", "thread-1", "conversation-1", &grant, NOW + 11)
        .unwrap();
    assert_ne!(old, fresh);
    assert!(s
        .store
        .verify_conversation_capability(&old, NOW + 12)
        .unwrap()
        .is_none());
    assert_eq!(
        s.store
            .verify_conversation_capability(&fresh, NOW + 12)
            .unwrap()
            .unwrap()
            .orchestration,
        OrchestrationAccess::Delegate
    );
    let child = delegate_after_restart(&s);
    let db = s.store.lock_connection().unwrap();
    assert_eq!(
        db.query_row(
            "SELECT run_id FROM orchestration_workers WHERE id=?1",
            [&child],
            |r| r.get::<_, String>(0)
        )
        .unwrap(),
        s.run_id
    );
    assert_eq!(
        db.query_row(
            "SELECT COUNT(*) FROM runs WHERE parent_conversation_id='conversation-1'",
            [],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        1
    );
    assert!(!db
        .query_row(
            "SELECT children_closed_at_ms IS NOT NULL FROM orchestration_workers WHERE id=?1",
            [&s.root.id],
            |r| r.get::<_, bool>(0)
        )
        .unwrap());
}
