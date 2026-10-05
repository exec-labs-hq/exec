//! V61 moves a chat's plan folder into `plan_sessions` and collapses the `plan`
//! origin and trigger, without losing a row anywhere else.

use rusqlite::Connection;

use super::*;

const SEED: &str = "
INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('user-1','a@example.test',1,1);
INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
  VALUES('repo-1','user-1','Exec','local','/tmp/exec','main',1,1);
INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path)
  VALUES('thread-1','repo-1','user-1','One',1,1,1,'main','/tmp/exec-1'),
        ('thread-2','repo-1','user-1','Two',1,1,1,'b2','/tmp/exec-2');
INSERT INTO conversations(id,thread_id,user_id,title,harness_id,created_at,updated_at)
  VALUES('conv-old','thread-1','user-1','Old','codex',1,1),
        ('conv-new','thread-1','user-1','New','codex',1,1),
        ('conv-chat','thread-2','user-1','Chat','codex',1,1);
INSERT INTO goals(id,user_id,organization_id,repository_id,slug,key,title,objective,origin,
                  created_at_ms,updated_at_ms,plan_folder)
  VALUES('goal-plan','user-1','','repo-1','plan-goal','EXE-1','Plan','Plan it','plan',1,50,'EXE-1-add-oauth'),
        ('goal-chat','user-1','','repo-1','chat-goal','EXE-2','Chat','Chat it','chat',1,1,NULL),
        ('goal-loop','user-1','','repo-1','loop-goal','EXE-3','Loop','Loop it','schedule',1,1,NULL);
INSERT INTO runs(id,goal_id,user_id,organization_id,repository_id,attempt_no,trigger,thread_id,
                 parent_conversation_id,phase,outcome,brief_snapshot,max_run_seconds,
                 report_timestamp_ms,created_at_ms,updated_at_ms)
  VALUES('run-plan-1','goal-plan','user-1','','repo-1',1,'plan','thread-1','conv-old','settled','succeeded','b',60,1,10,10),
        ('run-plan-2','goal-plan','user-1','','repo-1',2,'plan','thread-1','conv-new','running',NULL,'b',60,1,20,20),
        ('run-chat','goal-chat','user-1','','repo-1',1,'chat','thread-2','conv-chat','running',NULL,'b',60,1,1,1);
INSERT INTO run_jobs(run_id,state,created_at_ms,updated_at_ms) VALUES('run-chat','queued',1,1);
INSERT INTO goal_schedule_decisions(goal_id,decided_at_ms,decision,reason_code,run_id)
  VALUES('goal-loop',1,'skipped','still_working',NULL),('goal-plan',2,'admitted','ok','run-plan-2');
";

fn at_v60() -> Connection {
    let connection = Connection::open_in_memory().unwrap();
    connection
        .pragma_update(None, "foreign_keys", "ON")
        .unwrap();
    run_through(&connection, 60).unwrap();
    connection.execute_batch(SEED).unwrap();
    connection
}

fn count(connection: &Connection, sql: &str) -> i64 {
    connection.query_row(sql, [], |row| row.get(0)).unwrap()
}

#[test]
fn the_newest_plan_conversation_owns_the_folder() {
    let connection = at_v60();
    run_through(&connection, 61).unwrap();

    let rows: Vec<(String, String, String)> = connection
        .prepare("SELECT conversation_id,plan_folder,thread_id FROM plan_sessions")
        .unwrap()
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
        .unwrap()
        .map(Result::unwrap)
        .collect();
    assert_eq!(
        rows,
        vec![(
            "conv-new".into(),
            "EXE-1-add-oauth".into(),
            "thread-1".into()
        )]
    );
    assert_eq!(
        count(&connection, "SELECT created_at_ms FROM plan_sessions"),
        50
    );
}

#[test]
fn plan_origin_and_trigger_become_chat_and_nothing_else_changes() {
    let connection = at_v60();
    run_through(&connection, 61).unwrap();

    assert_eq!(
        count(
            &connection,
            "SELECT COUNT(*) FROM goals WHERE origin = 'plan'"
        ),
        0
    );
    assert_eq!(
        count(
            &connection,
            "SELECT COUNT(*) FROM goals WHERE origin = 'chat'"
        ),
        2
    );
    assert_eq!(count(&connection, "SELECT COUNT(*) FROM goals"), 3);
    assert_eq!(
        count(
            &connection,
            "SELECT COUNT(*) FROM runs WHERE trigger = 'plan'"
        ),
        0
    );
    assert_eq!(
        count(
            &connection,
            "SELECT COUNT(*) FROM runs WHERE trigger = 'chat'"
        ),
        3
    );
    assert_eq!(count(&connection, "SELECT COUNT(*) FROM run_jobs"), 1);
    assert_eq!(
        count(&connection, "SELECT COUNT(*) FROM goal_schedule_decisions"),
        2
    );
    assert_eq!(
        count(
            &connection,
            "SELECT COUNT(*) FROM pragma_table_info('goals') WHERE name = 'plan_folder'"
        ),
        0
    );
}

#[test]
fn constraints_and_indexes_are_rebuilt() {
    let connection = at_v60();
    run_through(&connection, 61).unwrap();

    assert_eq!(
        count(&connection, "SELECT COUNT(*) FROM pragma_foreign_key_check"),
        0
    );
    assert_eq!(
        connection
            .query_row("PRAGMA integrity_check", [], |row| row.get::<_, String>(0))
            .unwrap(),
        "ok"
    );
    for index in [
        "runs_live_per_goal_idx",
        "runs_live_parent_idx",
        "runs_board_idx",
        "runs_goal_idx",
        "goal_schedule_decisions_goal_idx",
        "plan_sessions_folder_idx",
        "plan_sessions_thread_idx",
    ] {
        assert_eq!(
            count(
                &connection,
                &format!(
                    "SELECT COUNT(*) FROM sqlite_master WHERE type='index' AND name='{index}'"
                )
            ),
            1,
            "{index}"
        );
    }
    assert!(connection
        .execute(
            "UPDATE goals SET origin = 'plan' WHERE id = 'goal-chat'",
            []
        )
        .is_err());
    assert!(connection
        .execute("UPDATE runs SET trigger = 'plan' WHERE id = 'run-chat'", [])
        .is_err());
    // Deleting a Goal still cascades to its Runs and their jobs.
    connection
        .execute("DELETE FROM goals WHERE id = 'goal-chat'", [])
        .unwrap();
    assert_eq!(count(&connection, "SELECT COUNT(*) FROM run_jobs"), 0);
}
