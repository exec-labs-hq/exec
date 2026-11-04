//! Deferring a bind takes back exactly that worker's bind, and only while nothing else owns it.
use super::message_fixture::{swarm, Swarm, NOW};
use crate::orchestration::delegate::DispatchPolicy;
use crate::orchestration::types::OrchestrationAccess;
use crate::store::mcp_capabilities::CapabilityGrant;
use rusqlite::params;

const CHAT: &str = "worker-chat";

/// Worker `a` bound to `worker-chat`: attempt running, worker active, capability live.
fn bound() -> Swarm {
    let s = swarm();
    {
        let db = s.store.lock_connection().unwrap();
        db.execute_batch(
            "INSERT INTO conversations(id,thread_id,user_id,title,harness_id,title_source,created_at,updated_at)
               SELECT 'worker-chat',thread_id,user_id,title,harness_id,title_source,created_at,updated_at
               FROM conversations WHERE id='conversation-1';",
        )
        .unwrap();
        db.execute(
            "INSERT INTO orchestration_worker_attempts(worker_id,generation,candidate_position,interface_mode,harness_id,state,may_have_mutated,started_at_ms,activity_state,child_conversation_id)
             VALUES(?1,1,0,'managed','codex','running',1,?2,'working',?3)",
            params![s.a.id, NOW, CHAT],
        )
        .unwrap();
        db.execute(
            "UPDATE orchestration_workers SET state='active',turn_phase='running' WHERE id=?1",
            [&s.a.id],
        )
        .unwrap();
    }
    s.store
        .issue_conversation_capability(
            "user-1",
            "thread-1",
            CHAT,
            &CapabilityGrant {
                run_id: Some(s.run_id.clone()),
                orchestration: OrchestrationAccess::Member,
                deadline_at_ms: NOW + 60_000,
            },
            NOW,
        )
        .unwrap();
    s
}

fn defer(s: &Swarm, generation: i64, conversation: &str) -> bool {
    s.store
        .orchestration_defer_bind(&s.a.id, generation, conversation, NOW + 1)
        .unwrap()
}

/// `(attempt state, attempt conversation, worker state, live capabilities)`.
fn facts(s: &Swarm) -> (String, Option<String>, String, i64) {
    let db = s.store.lock_connection().unwrap();
    db.query_row(
        "SELECT a.state, a.child_conversation_id, w.state,
           (SELECT COUNT(*) FROM mcp_conversation_capabilities WHERE conversation_id=?2 AND revoked_at_ms IS NULL)
         FROM orchestration_worker_attempts a JOIN orchestration_workers w ON w.id=a.worker_id WHERE w.id=?1",
        params![s.a.id, CHAT],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
    )
    .unwrap()
}

fn untouched(s: &Swarm) {
    assert_eq!(
        facts(s),
        ("running".into(), Some(CHAT.into()), "active".into(), 1)
    );
}

#[test]
fn deferral_preserves_identity_and_revokes_only_that_capability() {
    let s = bound();
    assert!(defer(&s, 1, CHAT));
    assert_eq!(
        facts(&s),
        ("admitting".into(), Some(CHAT.into()), "starting".into(), 0)
    );
    let db = s.store.lock_connection().unwrap();
    let generation: i64 = db
        .query_row(
            "SELECT current_generation FROM orchestration_workers WHERE id=?1",
            [&s.a.id],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(generation, 1, "same worker, same generation");
}

#[test]
fn a_stale_generation_or_other_conversation_changes_nothing() {
    let s = bound();
    assert!(
        !defer(&s, 2, CHAT),
        "a stale N+1 view cannot touch generation 1"
    );
    assert!(
        !defer(&s, 1, "conversation-1"),
        "another conversation's grant is never revoked"
    );
    untouched(&s);
}

#[test]
fn a_stop_owning_the_worker_declines_the_deferral() {
    for state in ["pending", "completed"] {
        let s = bound();
        {
            let db = s.store.lock_connection().unwrap();
            db.execute(
                "INSERT INTO orchestration_stop_operations(operation_id,run_id,target_worker_id,target_generation,scope,cause,state,target_count,created_at_ms)
                 VALUES('stop-1',?1,?2,1,'worker','user_stopped',?3,1,?4)",
                params![s.run_id, s.a.id, state, NOW],
            )
            .unwrap();
            db.execute(
                "INSERT INTO orchestration_stop_operation_targets(operation_id,worker_id,generation,may_have_mutated) VALUES('stop-1',?1,1,0)",
                [&s.a.id],
            )
            .unwrap();
        }
        assert!(!defer(&s, 1, CHAT), "stop {state} must keep ownership");
        untouched(&s);
    }
}

#[test]
fn a_settling_closed_or_archived_worker_is_never_brought_back() {
    for update in [
        "UPDATE orchestration_workers SET turn_phase='settling'",
        "UPDATE conversations SET state='closed' WHERE id='worker-chat'",
        "UPDATE conversations SET archived_at=5 WHERE id='worker-chat'",
        "UPDATE orchestration_workers SET children_closed_at_ms=5",
    ] {
        let s = bound();
        s.store
            .lock_connection()
            .unwrap()
            .execute(update, [])
            .unwrap();
        assert!(!defer(&s, 1, CHAT), "{update}");
        assert_eq!(facts(&s).0, "running", "{update}");
    }
}

#[test]
fn the_catalog_view_narrows_managed_starts_without_hiding_terminal_ones() {
    let s = bound();
    let at = |loaded: usize| {
        let policy = DispatchPolicy {
            rsi_swarm_enabled: true,
            machine_running_ceiling: 44,
            loaded_sessions: Some((0..loaded).map(|n| format!("chat-{n}")).collect()),
        };
        s.store
            .orchestration_capacity("conversation-1", &policy, NOW)
            .unwrap()
    };
    let full = at(32);
    assert!(!full.can_start_managed);
    assert!(
        full.can_start_read_only,
        "a terminal worker needs no Host session"
    );
    assert!(at(5).can_start_managed);
}
