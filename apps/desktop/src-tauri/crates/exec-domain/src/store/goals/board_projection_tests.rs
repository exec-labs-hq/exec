use rusqlite::params;

use super::super::*;
use crate::goal::schedule::ALL_WEEKDAYS;
use crate::goal::{GoalLane, GoalSlug};
use crate::store::Store;

fn fixture() -> Store {
    let store = Store::open_in_memory().unwrap();
    store
        .lock_connection()
        .unwrap()
        .execute_batch(
            "INSERT INTO users(id,email,updated_at,last_seen_at)
             VALUES('user-1','person@example.test',1,1);
             INSERT INTO repositories(
               id,user_id,name,origin,path,base_branch,created_at,updated_at
             ) VALUES('repository-1','user-1','Exec','local','/tmp/exec','main',1,1);
             INSERT INTO threads(
               id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path
             ) VALUES('thread-1','repository-1','user-1','Thread',1,1,1,'feature/goals','/tmp/exec');
             INSERT INTO conversations(
               id,thread_id,user_id,title,harness_id,title_source,created_at,updated_at
             ) VALUES('parent-1','thread-1','user-1','Parent','codex','generated',1,1);",
        )
        .unwrap();
    store
}

#[test]
fn one_scheduled_goal_with_thirty_runs_projects_one_latest_card() {
    let store = fixture();
    let slug = GoalSlug::parse("daily-reliability").unwrap();
    let goal = store
        .create_goal(&CreateGoal {
            id: "goal-1",
            user_id: "user-1",
            organization_id: "",
            repository_id: "repository-1",
            slug: &slug,
            title: "Improve reliability",
            objective: "Keep the service reliable.",
            origin: GoalOrigin::Schedule,
            now_ms: 10,
        })
        .unwrap();
    let schedule = Schedule {
        local_time: "09:00".to_string(),
        weekdays: ALL_WEEKDAYS,
        timezone: "UTC".to_string(),
    };
    store
        .set_goal_schedule(
            "user-1",
            &goal.id,
            GoalScheduleUpdate {
                expected_version: goal.version,
                schedule: &schedule,
                state: ScheduleState::Enabled,
                max_run_seconds: 600,
                now_ms: 11,
            },
        )
        .unwrap();

    let connection = store.lock_connection().unwrap();
    for attempt in 1..=30 {
        let is_latest = attempt == 30;
        connection
            .execute(
                "INSERT INTO runs(
                   id,goal_id,user_id,organization_id,repository_id,attempt_no,trigger,thread_id,
                   parent_conversation_id,phase,outcome,brief_snapshot,max_run_seconds,
                   report_timestamp_ms,created_at_ms,updated_at_ms
                 ) VALUES(?1,'goal-1','user-1','','repository-1',?2,'schedule','thread-1',
                   'parent-1',?3,?4,'Keep the service reliable.',600,?2,?2,?2)",
                params![
                    format!("run-{attempt}"),
                    attempt,
                    if is_latest { "running" } else { "settled" },
                    if is_latest { None } else { Some("succeeded") },
                ],
            )
            .unwrap();
    }
    for worker in ["worker-1", "worker-2"] {
        connection
            .execute(
                "INSERT INTO orchestration_workers(
                   id,run_id,role_id,role_name,planner,mutation_capability,title,task,state,
                   current_generation,created_at_ms,updated_at_ms
                 ) VALUES(?1,'run-30','role','Role',0,'read_only','Title','Work','active',1,30,30)",
                [worker],
            )
            .unwrap();
        connection
            .execute(
                "INSERT INTO orchestration_worker_attempts(
                   worker_id,generation,candidate_position,interface_mode,harness_id,state,
                   may_have_mutated,started_at_ms
                 ) VALUES(?1,1,0,'managed','codex','running',0,30)",
                [worker],
            )
            .unwrap();
    }
    connection
        .execute(
            "INSERT INTO orchestration_queued_requests(
               queue_id,user_id,thread_id,parent_conversation_id,role_id,task,title,created_at_ms
             ) VALUES('queue-1','user-1','thread-1','parent-1','role','Queued work','Queued',30)",
            [],
        )
        .unwrap();
    drop(connection);

    let board = store
        .goal_board_page("user-1", "repository-1", None, 200)
        .unwrap();

    assert_eq!(board.items.len(), 1);
    let card = &board.items[0];
    assert_eq!(card.latest_run.as_ref().map(|run| run.attempt_no), Some(30));
    assert_eq!(card.lane, GoalLane::Running);
    assert_eq!(card.repository.name, "Exec");
    assert_eq!(card.repository.branch, "feature/goals");
    assert_eq!(card.schedule.as_ref().unwrap().cadence_label, "daily");
    assert_eq!(card.local_workers.as_ref().unwrap().working, 2);
    assert_eq!(card.local_workers.as_ref().unwrap().queued, 1);
    assert_eq!(card.harness_id.as_deref(), Some("codex"));
}
