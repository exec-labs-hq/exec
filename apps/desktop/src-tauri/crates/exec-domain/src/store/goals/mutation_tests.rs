use super::*;
use crate::goal::{GoalSlug, RunPhase};
use crate::store::Store;

fn fixture() -> Store {
    let store = Store::open_in_memory().unwrap();
    store
        .lock_connection()
        .unwrap()
        .execute_batch(
            "\
             INSERT INTO users(id,email,updated_at,last_seen_at)
             VALUES('user-1','person@example.test',1,1);
             INSERT INTO repositories(
               id,user_id,name,origin,path,base_branch,created_at,updated_at
             ) VALUES('repository-1','user-1','Exec','local','/tmp/exec','main',1,1);
             INSERT INTO threads(
               id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path
             ) VALUES('thread-1','repository-1','user-1','Thread',1,1,1,'main','/tmp/exec-thread');",
        )
        .unwrap();
    store
}

fn create_goal(store: &Store, id: &str, now_ms: i64) -> GoalRecord {
    let slug = GoalSlug::parse(&format!("goal-{id}")).unwrap();
    store
        .create_goal(&CreateGoal {
            id,
            user_id: "user-1",
            organization_id: "",
            repository_id: "repository-1",
            slug: &slug,
            title: "Improve reliability",
            objective: "Make the service resilient.",
            origin: GoalOrigin::Plan,
            now_ms,
        })
        .unwrap()
}

#[test]
fn versioned_goal_mutations_reject_stale_or_empty_edits() {
    let store = fixture();
    let created = create_goal(&store, "one", 10);
    let empty = GoalPatch {
        title: None,
        objective: None,
        priority: None,
    };
    assert!(store
        .update_goal("user-1", "one", created.version, &empty, 11)
        .is_err());

    let patch = GoalPatch {
        title: Some("Strengthen reliability"),
        objective: None,
        priority: Some(GoalPriority::High),
    };
    let updated = store
        .update_goal("user-1", "one", created.version, &patch, 12)
        .unwrap();
    assert_eq!(updated.title, "Strengthen reliability");
    assert_eq!(updated.priority, GoalPriority::High);
    assert_eq!(updated.version, created.version + 1);
    assert!(store
        .update_goal("user-1", "one", created.version, &patch, 13)
        .is_err());
}

#[test]
fn attaching_a_plan_is_local_and_archiving_preserves_the_record() {
    let store = fixture();
    let created = create_goal(&store, "one", 10);
    let attached = store
        .attach_goal_plan(
            "user-1",
            "one",
            created.version,
            "cloud-plan-not-present-locally",
            11,
        )
        .unwrap();
    assert_eq!(
        attached.plan_id.as_deref(),
        Some("cloud-plan-not-present-locally")
    );
    let archived = store
        .archive_goal("user-1", "one", attached.version, 12)
        .unwrap();
    assert_eq!(archived.archived_at_ms, Some(12));
    assert_eq!(archived.version, attached.version + 1);
    assert!(store.goal("user-1", "one").unwrap().is_some());
    assert!(store
        .goal_board_page("user-1", "repository-1", None, 1)
        .unwrap()
        .items
        .is_empty());
}

#[test]
fn board_and_run_history_use_bounded_stable_keysets() {
    let store = fixture();
    for index in 0..201 {
        create_goal(&store, &format!("{index:03}"), 10);
    }
    let first = store
        .goal_board_page("user-1", "repository-1", None, 10_000)
        .unwrap();
    assert_eq!(first.items.len(), 200);
    let cursor = first.next_cursor.as_deref().unwrap();
    let second = store
        .goal_board_page("user-1", "repository-1", Some(cursor), 200)
        .unwrap();
    assert_eq!(second.items.len(), 1);
    assert!(second.next_cursor.is_none());

    let goal = first.items[0].goal.clone();
    for attempt in 1..=2 {
        store
            .create_run(&NewRun {
                id: &format!("run-{attempt}"),
                goal_id: &goal.id,
                user_id: "user-1",
                thread_id: "thread-1",
                parent_conversation_id: None,
                trigger: RunTrigger::Manual,
                phase: RunPhase::Running,
                brief_snapshot: "Improve reliability",
                max_run_seconds: 60,
                report_timestamp_ms: 10 + attempt,
                now_ms: 10 + attempt,
            })
            .unwrap();
        if attempt == 1 {
            store
                .lock_connection()
                .unwrap()
                .execute(
                    "UPDATE runs SET phase='settled',outcome='succeeded' WHERE id='run-1'",
                    [],
                )
                .unwrap();
        }
    }
    let page = store.goal_runs_page("user-1", &goal.id, None, 1).unwrap();
    assert_eq!(page.items.len(), 1);
    assert_eq!(page.items[0].attempt_no, 2);
    let next = store
        .goal_runs_page("user-1", &goal.id, page.next_cursor.as_deref(), 1)
        .unwrap();
    assert_eq!(next.items[0].attempt_no, 1);
    let detail = store
        .goal_detail("user-1", &goal.id, None, 1)
        .unwrap()
        .unwrap();
    assert_eq!(detail.goal.id, goal.id);
    assert_eq!(detail.runs.items[0].attempt_no, 2);
}

#[test]
fn malformed_cursors_and_other_owners_are_not_accepted() {
    let store = fixture();
    let created = create_goal(&store, "one", 10);
    store
        .lock_connection()
        .unwrap()
        .execute(
            "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES(?1,?2,1,1)",
            ["user-2", "other@example.test"],
        )
        .unwrap();
    assert!(store
        .goal_board_page("user-1", "repository-1", Some("not-a-cursor"), 1)
        .is_err());
    assert!(store
        .goal_runs_page("user-1", &created.id, Some("v1:0:"), 1)
        .is_err());
    assert!(store.goal("user-2", &created.id).unwrap().is_none());
    assert!(store
        .attach_goal_plan("user-2", &created.id, created.version, "plan-1", 11)
        .is_err());
}

#[test]
fn objective_writes_are_bounded() {
    let store = fixture();
    let created = create_goal(&store, "one", 10);
    let oversized = "x".repeat(16 * 1024 + 1);
    let patch = GoalPatch {
        title: None,
        objective: Some(&oversized),
        priority: None,
    };

    assert!(store
        .update_goal("user-1", &created.id, created.version, &patch, 11)
        .is_err());
}
