use crate::goal::RunPhase;
use crate::store::goals::{
    GoalOrigin, GoalPatch, GoalProjectionTarget, NewRun, RunTrigger, GOAL_PROJECTION_LEASE_MS,
};

use super::outbox_tests::{create_goal, fixture};

#[test]
fn a_stale_failure_cannot_dead_letter_a_newer_goal_snapshot() {
    let store = fixture();
    let (goal_id, version) = create_goal(&store, "goal-fenced", "org_1", GoalOrigin::Chat);
    let claimed = store
        .claim_goal_projection("user-1", "org_1", "test-worker", 20)
        .unwrap()
        .unwrap();
    assert_eq!(claimed.target, GoalProjectionTarget::Goal);
    assert_eq!(claimed.payload_version, version);

    store
        .update_goal(
            "user-1",
            &goal_id,
            version,
            &GoalPatch {
                title: Some("A newer complete snapshot"),
                objective: None,
                priority: None,
            },
            30,
        )
        .unwrap();
    store.acknowledge_goal_projection(&claimed, 31).unwrap();
    store
        .fail_goal_projection(&claimed, "invalid_request", false, 32)
        .unwrap();

    let row: (String, i64, Option<String>) = store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT state,payload_version,last_reason_code FROM goal_projection_outbox
             WHERE target_kind='goal' AND target_id=?1",
            [&goal_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .unwrap();
    assert_eq!(row, ("pending".into(), version + 1, None));
}

#[test]
fn a_late_claim_holder_cannot_settle_a_reclaimed_projection() {
    let store = fixture();
    let (goal_id, _) = create_goal(&store, "goal-reclaimed", "org_1", GoalOrigin::Chat);
    let first = store
        .claim_goal_projection("user-1", "org_1", "test-worker", 100)
        .unwrap()
        .unwrap();
    let second = store
        .claim_goal_projection(
            "user-1",
            "org_1",
            "test-worker",
            100 + GOAL_PROJECTION_LEASE_MS + 1,
        )
        .unwrap()
        .unwrap();
    assert_ne!(first.claim_token, second.claim_token);

    store.acknowledge_goal_projection(&first, 200).unwrap();
    store
        .fail_goal_projection(&first, "invalid_request", false, 201)
        .unwrap();

    let state: (String, String, i64) = store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT state,claimed_by,payload_version FROM goal_projection_outbox
             WHERE target_kind='goal' AND target_id=?1",
            [&goal_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .unwrap();
    assert_eq!(
        state,
        ("claimed".into(), second.claim_token, second.payload_version)
    );
}

#[test]
fn a_newer_projection_starts_with_a_fresh_retry_budget() {
    let store = fixture();
    let (goal_id, version) = create_goal(&store, "goal-fresh-budget", "org_1", GoalOrigin::Chat);
    let first = store
        .claim_goal_projection("user-1", "org_1", "test-worker", 100)
        .unwrap()
        .unwrap();
    store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE goal_projection_outbox
             SET attempt=7,not_before_ms=999,last_reason_code='old_failure'
             WHERE target_kind='goal' AND target_id=?1",
            [&goal_id],
        )
        .unwrap();

    store
        .update_goal(
            "user-1",
            &goal_id,
            version,
            &GoalPatch {
                title: Some("The replacement snapshot"),
                objective: None,
                priority: None,
            },
            110,
        )
        .unwrap();
    let released: (
        String,
        i64,
        Option<String>,
        Option<i64>,
        i64,
        Option<String>,
    ) = store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT state,attempt,claimed_by,lease_until_ms,not_before_ms,last_reason_code
             FROM goal_projection_outbox
             WHERE target_kind='goal' AND target_id=?1",
            [&goal_id],
            |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                    row.get(5)?,
                ))
            },
        )
        .unwrap();
    assert_eq!(released, ("pending".into(), 0, None, None, 110, None));

    let replacement = store
        .claim_goal_projection("user-1", "org_1", "test-worker", 120)
        .unwrap()
        .unwrap();
    assert_ne!(first.claim_token, replacement.claim_token);
    assert_eq!(replacement.payload_version, version + 1);
    store
        .fail_goal_projection(&replacement, "cloud_unavailable", true, 121)
        .unwrap();

    let retry: (String, i64, i64) = store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT state,attempt,payload_version FROM goal_projection_outbox
             WHERE target_kind='goal' AND target_id=?1",
            [&goal_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .unwrap();
    assert_eq!(retry, ("pending".into(), 1, version + 1));
}

#[test]
fn an_outage_keeps_unclaimed_run_projections_bounded() {
    let store = fixture();

    for sequence in 0..513 {
        let (goal_id, _) = create_goal(
            &store,
            &format!("goal-bounded-{sequence:03}"),
            "org_1",
            GoalOrigin::Chat,
        );
        let run_id = format!("run-{sequence:03}");
        store
            .create_run(&NewRun {
                id: &run_id,
                goal_id: &goal_id,
                user_id: "user-1",
                thread_id: "thread-1",
                parent_conversation_id: None,
                trigger: RunTrigger::Manual,
                phase: RunPhase::Planning,
                brief_snapshot: "A bounded projection summary",
                max_run_seconds: 60,
                report_timestamp_ms: sequence,
                now_ms: 1_000 + sequence,
            })
            .unwrap();
    }

    let connection = store.lock_connection().unwrap();
    let count: i64 = connection
        .query_row(
            "SELECT COUNT(*) FROM goal_projection_outbox
             WHERE target_kind='run' AND state<>'claimed'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    let oldest_exists: bool = connection
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM goal_projection_outbox
             WHERE target_kind='run' AND target_id='run-000')",
            [],
            |row| row.get(0),
        )
        .unwrap();
    let newest_exists: bool = connection
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM goal_projection_outbox
             WHERE target_kind='run' AND target_id='run-512')",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(count, 512);
    assert!(!oldest_exists);
    assert!(newest_exists);
}
