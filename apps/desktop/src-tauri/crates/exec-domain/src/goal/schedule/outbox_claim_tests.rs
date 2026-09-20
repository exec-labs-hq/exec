use rusqlite::params;

use super::outbox_tests::{create_goal, fixture};
use crate::goal::GoalSlug;
use crate::store::goals::{CreateGoal, GoalOrigin, GoalRunAdmission};

fn admit_manual_run(store: &crate::store::Store, user_id: &str, goal_id: &str, id: &str) -> String {
    match store
        .admit_manual_goal_run(user_id, goal_id, id, 600, 20)
        .unwrap()
    {
        GoalRunAdmission::Admitted(run) => run.id,
        other => panic!("expected manual admission, got {other:?}"),
    }
}

fn add_other_user_goal(store: &crate::store::Store) -> (String, String) {
    store
        .lock_connection()
        .unwrap()
        .execute_batch(
            "INSERT INTO users(id,email,updated_at,last_seen_at)
             VALUES('user-2','other@example.test',1,1);
             INSERT INTO repositories(
               id,user_id,name,origin,path,base_branch,created_at,updated_at,remote_url
             ) VALUES(
               'repository-2','user-2','Other','local','/tmp/other','main',1,1,
               'git@github.com:exec/other.git'
             );
             INSERT INTO threads(
               id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path
             ) VALUES('thread-2','repository-2','user-2','Other thread',1,1,1,'main','/tmp/other-thread');",
        )
        .unwrap();
    let slug = GoalSlug::parse("other-user-goal").unwrap();
    let goal = store
        .create_goal(&CreateGoal {
            id: "goal-other-user",
            user_id: "user-2",
            organization_id: "",
            repository_id: "repository-2",
            slug: &slug,
            title: "Other goal",
            objective: "Keep this local to its owner.",
            origin: GoalOrigin::Chat,
            now_ms: 12,
        })
        .unwrap();
    let run_id = admit_manual_run(store, "user-2", &goal.id, "other-manual");
    (goal.id, run_id)
}

#[test]
fn authenticated_claim_stamps_owned_goal_and_runs_then_queues_current_snapshots() {
    let store = fixture();
    let (goal_id, _) = create_goal(&store, "goal-local-claim", "", GoalOrigin::Chat);
    let run_id = admit_manual_run(&store, "user-1", &goal_id, "manual-claim");
    let (other_goal_id, other_run_id) = add_other_user_goal(&store);

    assert_eq!(
        store
            .claim_unassigned_goal_projections("user-1", "", 25)
            .unwrap(),
        0
    );
    assert_eq!(
        store
            .claim_unassigned_goal_projections("user-1", "org_1", 30)
            .unwrap(),
        1
    );

    let connection = store.lock_connection().unwrap();
    let claimed: (String, String) = connection
        .query_row(
            "SELECT goal.organization_id,run.organization_id
             FROM goals AS goal JOIN runs AS run ON run.goal_id=goal.id
             WHERE goal.id=?1 AND run.id=?2",
            params![&goal_id, &run_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(claimed, ("org_1".into(), "org_1".into()));

    let queued: Vec<(String, String, String)> = {
        let mut statement = connection
            .prepare(
                "SELECT target_kind,target_id,organization_id
             FROM goal_projection_outbox ORDER BY target_kind,target_id",
            )
            .unwrap();
        statement
            .query_map([], |row| {
                Ok::<(String, String, String), rusqlite::Error>((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                ))
            })
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap()
    };
    assert_eq!(
        queued,
        vec![
            ("goal".into(), goal_id.clone(), "org_1".into()),
            ("run".into(), run_id.clone(), "org_1".into()),
        ]
    );

    let other: (String, String, i64) = connection
        .query_row(
            "SELECT goal.organization_id,run.organization_id,
                    (SELECT COUNT(*) FROM goal_projection_outbox WHERE target_id IN (?1,?2))
             FROM goals AS goal JOIN runs AS run ON run.goal_id=goal.id
             WHERE goal.id=?1 AND run.id=?2",
            params![&other_goal_id, &other_run_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .unwrap();
    assert_eq!(other, ("".into(), "".into(), 0));
    drop(connection);

    assert_eq!(
        store
            .claim_unassigned_goal_projections("user-1", "org_1", 40)
            .unwrap(),
        0
    );
}
