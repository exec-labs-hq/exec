use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;

use chrono::{TimeZone, Utc};
use rusqlite::params;

use super::outbox::outbox_pass;
use crate::cloud_api::{CloudGateway, Request};
use crate::goal::GoalSlug;
use crate::reliability::ServiceError;
use crate::store::goals::{
    CreateGoal, GoalOrigin, GoalRunAdmission, GoalScheduleAdmission, GoalScheduleUpdate, RunRecord,
    RunTrigger,
};
use crate::store::Store;

struct UnavailableCloud;

impl CloudGateway for UnavailableCloud {
    fn send_bytes<'a>(
        &'a self,
        _: Request<'a>,
    ) -> Pin<Box<dyn Future<Output = Result<Vec<u8>, ServiceError>> + Send + 'a>> {
        Box::pin(async {
            Err(ServiceError::new(
                "cloud_unavailable",
                "Cloud is unavailable.",
                true,
            ))
        })
    }
}

pub(super) fn fixture() -> Arc<Store> {
    let store = Arc::new(Store::open_in_memory().unwrap());
    store
        .lock_connection()
        .unwrap()
        .execute_batch(
            "INSERT INTO users(id,email,updated_at,last_seen_at)
             VALUES('user-1','person@example.test',1,1);
             INSERT INTO repositories(
               id,user_id,name,origin,path,base_branch,created_at,updated_at,remote_url
             ) VALUES(
               'repository-1','user-1','Exec','local','/tmp/exec','main',1,1,
               'git@github.com:exec/exec.git'
             );
             INSERT INTO threads(
               id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path
             ) VALUES('thread-1','repository-1','user-1','Thread',1,1,1,'main','/tmp/exec-thread');",
        )
        .unwrap();
    store
}

pub(super) fn create_goal(
    store: &Store,
    id: &str,
    organization_id: &str,
    origin: GoalOrigin,
) -> (String, i64) {
    let slug = GoalSlug::parse(&format!("goal-{id}")).unwrap();
    let goal = store
        .create_goal(&CreateGoal {
            id,
            user_id: "user-1",
            organization_id,
            repository_id: "repository-1",
            slug: &slug,
            title: "Publish durable state",
            objective: "Keep the team projection current.",
            origin,
            now_ms: 10,
        })
        .unwrap();
    (goal.id, goal.version)
}

fn admitted_manual_run(store: &Store, goal_id: &str) -> RunRecord {
    match store
        .admit_manual_goal_run("user-1", goal_id, "manual-1", 600, 20)
        .unwrap()
    {
        GoalRunAdmission::Admitted(run) => run,
        other => panic!("expected manual admission, got {other:?}"),
    }
}

#[tokio::test]
async fn unreachable_cloud_retries_without_blocking_manual_or_scheduled_admission() {
    let store = fixture();
    let (manual_goal_id, _) = create_goal(&store, "goal-manual", "org_1", GoalOrigin::Chat);
    let manual_run = admitted_manual_run(&store, &manual_goal_id);

    let (other_goal_id, _) = create_goal(&store, "goal-other-org", "org_2", GoalOrigin::Chat);
    assert_eq!(
        outbox_pass(&UnavailableCloud, &store, "user-1", "org_1").await,
        Ok(())
    );
    let state: (String, i64, String) = store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT state,attempt,last_reason_code FROM goal_projection_outbox
             WHERE target_kind='goal' AND target_id=?1",
            [&manual_goal_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .unwrap();
    assert_eq!(state, ("pending".into(), 1, "cloud_unavailable".into()));
    assert_eq!(
        store.run("user-1", &manual_run.id).unwrap(),
        Some(manual_run)
    );
    let other_attempt: i64 = store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT attempt FROM goal_projection_outbox
             WHERE target_kind='goal' AND target_id=?1",
            [&other_goal_id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(other_attempt, 0);

    let (scheduled_goal_id, version) =
        create_goal(&store, "goal-scheduled", "org_1", GoalOrigin::Schedule);
    let schedule = super::Schedule {
        local_time: "09:00".into(),
        weekdays: super::ALL_WEEKDAYS,
        timezone: "UTC".into(),
    };
    store
        .set_goal_schedule(
            "user-1",
            &scheduled_goal_id,
            GoalScheduleUpdate {
                expected_version: version,
                schedule: &schedule,
                state: super::ScheduleState::Enabled,
                max_run_seconds: 600,
                now_ms: 30,
            },
        )
        .unwrap();
    let scheduled_for_ms = Utc
        .with_ymd_and_hms(2026, 9, 19, 9, 0, 0)
        .unwrap()
        .timestamp_millis();
    let scheduled_run = match store
        .admit_scheduled_goal("user-1", &scheduled_goal_id, scheduled_for_ms, 40)
        .unwrap()
    {
        GoalScheduleAdmission::Admitted(run) => run,
        other => panic!("expected scheduled admission, got {other:?}"),
    };

    assert_eq!(
        store.run("user-1", &scheduled_run.id).unwrap(),
        Some(scheduled_run)
    );
    let targets: i64 = store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT COUNT(*) FROM goal_projection_outbox
             WHERE goal_id=?1 AND target_kind IN ('goal','run')",
            [&scheduled_goal_id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(targets, 2);
}

#[test]
fn an_empty_organization_id_keeps_goal_and_run_projections_local_only() {
    let store = fixture();
    let (goal_id, _) = create_goal(&store, "goal-local", "", GoalOrigin::Chat);
    let run = admitted_manual_run(&store, &goal_id);
    let count: i64 = store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT COUNT(*) FROM goal_projection_outbox WHERE target_id IN (?1,?2)",
            params![&goal_id, &run.id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(count, 0);
}

#[test]
fn goal_plan_id_survives_run_admission_and_run_payload_stays_redacted() {
    let store = fixture();
    let (goal_id, _) = create_goal(&store, "goal-redacted", "org_1", GoalOrigin::Chat);
    let goal = store.goal("user-1", &goal_id).unwrap().unwrap();
    store
        .attach_goal_plan("user-1", &goal_id, goal.version, "plan_1", 15)
        .unwrap();
    let run = admitted_manual_run(&store, &goal_id);
    let goal_payload: String = store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT payload FROM goal_projection_outbox WHERE target_kind='goal' AND target_id=?1",
            [&goal_id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(
        serde_json::from_str::<serde_json::Value>(&goal_payload).unwrap()["planId"],
        "plan_1"
    );
    let payload: String = store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT payload FROM goal_projection_outbox WHERE target_kind='run' AND target_id=?1",
            [&run.id],
            |row| row.get(0),
        )
        .unwrap();
    let value: serde_json::Value = serde_json::from_str(&payload).unwrap();
    for local_field in [
        "threadId",
        "briefSnapshot",
        "parentConversationId",
        "maxRunSeconds",
        "workerCount",
        "mailbox",
        "journal",
    ] {
        assert!(
            value.get(local_field).is_none(),
            "{local_field} must stay local"
        );
    }
    assert_eq!(value["trigger"], serde_json::json!(RunTrigger::Manual));
    assert_eq!(value["goalVersion"], 2);
    assert_eq!(
        value["progressSummary"],
        "Keep the team projection current."
    );
}

#[test]
fn run_projection_redacts_local_paths_and_worktree_identifiers() {
    let store = fixture();
    let (goal_id, _) = create_goal(&store, "goal-progress", "org_1", GoalOrigin::Chat);
    let run = admitted_manual_run(&store, &goal_id);
    store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE runs SET brief_snapshot=?1,version=version+1 WHERE id=?2",
            params![
                "Inspect path=/Users/sam/exec/worktrees/review-42 in worktree=review-42 before continuing.",
                &run.id
            ],
        )
        .unwrap();
    store.enqueue_run_projection("user-1", &run.id, 30).unwrap();

    let payload: String = store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT payload FROM goal_projection_outbox WHERE target_kind='run' AND target_id=?1",
            [&run.id],
            |row| row.get(0),
        )
        .unwrap();
    let summary = serde_json::from_str::<serde_json::Value>(&payload).unwrap()["progressSummary"]
        .as_str()
        .unwrap()
        .to_string();
    assert_eq!(
        summary,
        "Inspect [local path] in local workspace before continuing."
    );
    assert!(summary.chars().count() <= 280);
    assert!(!summary.contains("/Users/sam"));
    assert!(!summary.contains("review-42"));
}
