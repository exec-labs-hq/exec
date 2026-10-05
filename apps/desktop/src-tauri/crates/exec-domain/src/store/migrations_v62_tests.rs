//! V62 detaches every conversation Run from its hidden Goal and drops the
//! hidden Goals, without losing a Run, a worker, or a scheduled Loop.

use rusqlite::Connection;

use super::*;

const SEED: &str = "
INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('user-1','a@example.test',1,1);
INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
  VALUES('repo-1','user-1','Exec','local','/tmp/exec','main',1,1);
INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path)
  VALUES('thread-1','repo-1','user-1','One',1,1,1,'main','/tmp/exec-1'),
        ('thread-2','repo-1','user-1','Two',1,1,1,'b2','/tmp/exec-2'),
        ('thread-3','repo-1','user-1','Three',1,1,1,'b3','/tmp/exec-3');
INSERT INTO conversations(id,thread_id,user_id,title,harness_id,created_at,updated_at)
  VALUES('conv-a','thread-1','user-1','A','codex',1,1),
        ('conv-b','thread-2','user-1','B','codex',1,1);
INSERT INTO goals(id,user_id,organization_id,repository_id,slug,key,title,objective,origin,
                  schedule_json,schedule_state,schedule_max_run_seconds,next_due_at_ms,
                  created_at_ms,updated_at_ms)
  VALUES('goal-chat-a','user-1','','repo-1','chat-a','EXE-1','A','a','chat',NULL,NULL,NULL,NULL,1,1),
        ('goal-chat-b','user-1','','repo-1','chat-b','EXE-2','B','b','chat',NULL,NULL,NULL,NULL,1,1),
        ('goal-loop','user-1','','repo-1','loop','EXE-3','Loop','l','schedule',
         '{\"kind\":\"x\"}','enabled',3600,500,1,1),
        ('goal-tracked','user-1','','repo-1','tracked','EXE-4','Tracked','t','chat',
         '{\"kind\":\"x\"}','paused',3600,NULL,1,1);
INSERT INTO runs(id,goal_id,user_id,organization_id,repository_id,attempt_no,trigger,thread_id,
                 parent_conversation_id,phase,outcome,brief_snapshot,max_run_seconds,
                 report_timestamp_ms,created_at_ms,updated_at_ms)
  VALUES('run-a','goal-chat-a','user-1','','repo-1',1,'chat','thread-1','conv-a','running',NULL,'a',60,1,1,1),
        ('run-b','goal-chat-b','user-1','','repo-1',1,'chat','thread-2','conv-b','planning',NULL,'b',60,1,1,1),
        ('run-loop','goal-loop','user-1','','repo-1',1,'schedule','thread-3',NULL,'needs_human',NULL,'l',60,1,1,1),
        ('run-done','goal-loop','user-1','','repo-1',2,'manual','thread-3',NULL,'settled','succeeded','l',60,1,1,1);
INSERT INTO run_jobs(run_id,state,created_at_ms,updated_at_ms) VALUES('run-a','queued',1,1);
INSERT INTO goal_schedule_decisions(goal_id,decided_at_ms,decision,reason_code,run_id)
  VALUES('goal-loop',1,'admitted','ok','run-loop'),('goal-loop',2,'skipped','still_working',NULL);
";

fn at_v61() -> Connection {
    let connection = Connection::open_in_memory().unwrap();
    connection
        .pragma_update(None, "foreign_keys", "ON")
        .unwrap();
    run_through(&connection, 61).unwrap();
    connection.execute_batch(SEED).unwrap();
    connection
}

fn count(connection: &Connection, sql: &str) -> i64 {
    connection.query_row(sql, [], |row| row.get(0)).unwrap()
}

#[test]
fn conversation_runs_lose_their_goal_and_hidden_goals_are_gone() {
    let connection = at_v61();
    run_through(&connection, 62).unwrap();

    assert_eq!(count(&connection, "SELECT COUNT(*) FROM runs"), 4);
    assert_eq!(
        count(
            &connection,
            "SELECT COUNT(*) FROM runs WHERE id IN ('run-a','run-b')
               AND goal_id IS NULL AND goal_version IS NULL"
        ),
        2
    );
    assert_eq!(
        count(
            &connection,
            "SELECT COUNT(*) FROM goals WHERE id LIKE 'goal-chat-%'"
        ),
        0
    );
    assert_eq!(count(&connection, "SELECT COUNT(*) FROM run_jobs"), 1);
}

#[test]
fn a_scheduled_goal_keeps_its_runs_decisions_and_schedule() {
    let connection = at_v61();
    run_through(&connection, 62).unwrap();

    assert_eq!(
        count(
            &connection,
            "SELECT COUNT(*) FROM runs WHERE goal_id='goal-loop'"
        ),
        2
    );
    assert_eq!(
        count(
            &connection,
            "SELECT next_due_at_ms FROM goals WHERE id='goal-loop'"
        ),
        500
    );
    assert_eq!(
        count(&connection, "SELECT COUNT(*) FROM goal_schedule_decisions"),
        2
    );
}

#[test]
fn a_chat_goal_that_was_given_a_schedule_is_a_loop_and_stays() {
    let connection = at_v61();
    run_through(&connection, 62).unwrap();

    assert_eq!(
        count(
            &connection,
            "SELECT COUNT(*) FROM goals WHERE id='goal-tracked'"
        ),
        1
    );
}

#[test]
fn run_phase_queued_replaces_planning_and_review_folds_into_running() {
    let connection = at_v61();
    run_through(&connection, 62).unwrap();

    let phase = |id: &str| -> String {
        connection
            .query_row("SELECT phase FROM runs WHERE id=?1", [id], |row| row.get(0))
            .unwrap()
    };
    assert_eq!(phase("run-b"), "queued");
    assert_eq!(phase("run-loop"), "needs_human");
    assert_eq!(phase("run-done"), "settled");
    for dead in ["review", "planning"] {
        assert!(connection
            .execute(
                "INSERT INTO runs(id,goal_id,goal_version,user_id,organization_id,repository_id,
                   attempt_no,trigger,thread_id,phase,brief_snapshot,max_run_seconds,
                   report_timestamp_ms,created_at_ms,updated_at_ms)
                 VALUES('x','goal-loop',1,'user-1','','repo-1',9,'manual','thread-3',?1,'b',60,1,1,1)",
                [dead],
            )
            .is_err());
    }
}

#[test]
fn only_a_queued_loop_run_may_have_no_thread() {
    let connection = at_v61();
    run_through(&connection, 62).unwrap();
    let insert = |goal: Option<&str>, version: Option<i64>, phase: &str, id: &str| {
        connection.execute(
            "INSERT INTO runs(id,goal_id,goal_version,user_id,organization_id,repository_id,
               attempt_no,trigger,thread_id,phase,brief_snapshot,max_run_seconds,
               report_timestamp_ms,created_at_ms,updated_at_ms)
             VALUES(?1,?2,?3,'user-1','','repo-1',7,'manual',NULL,?4,'b',60,1,1,1)",
            rusqlite::params![id, goal, version, phase],
        )
    };
    assert!(insert(None, None, "queued", "no-goal").is_err());
    assert!(insert(Some("goal-loop"), Some(1), "running", "running-no-thread").is_err());
    assert!(insert(Some("goal-tracked"), Some(1), "queued", "queued-no-thread").is_ok());
}

#[test]
fn a_run_needs_a_goal_version_exactly_when_it_has_a_goal() {
    let connection = at_v61();
    run_through(&connection, 62).unwrap();
    let insert = |goal: Option<&str>, version: Option<i64>| {
        connection.execute(
            "INSERT INTO runs(id,goal_id,goal_version,user_id,organization_id,repository_id,
               attempt_no,trigger,thread_id,phase,brief_snapshot,max_run_seconds,
               report_timestamp_ms,created_at_ms,updated_at_ms)
             VALUES(lower(hex(randomblob(4))),?1,?2,'user-1','','repo-1',8,'manual','thread-3',
               'running','b',60,1,1,1)",
            rusqlite::params![goal, version],
        )
    };
    assert!(insert(None, Some(1)).is_err());
    assert!(insert(Some("goal-loop"), None).is_err());
}

#[test]
fn the_rebuild_leaves_no_dangling_reference() {
    let connection = at_v61();
    run_through(&connection, 62).unwrap();

    let violations: i64 = connection
        .prepare("PRAGMA foreign_key_check")
        .unwrap()
        .query_map([], |_| Ok(()))
        .unwrap()
        .count() as i64;
    assert_eq!(violations, 0);
    assert_eq!(
        connection
            .query_row("PRAGMA integrity_check", [], |row| row.get::<_, String>(0))
            .unwrap(),
        "ok"
    );
}
