//! V63 renames Goals to Loops without moving a row, and keeps every Run,
//! decision, and notification reachable under the new names.

use rusqlite::Connection;

use super::*;

const SEED: &str = "
INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('user-1','a@example.test',1,1);
INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
  VALUES('repo-1','user-1','Exec','local','/tmp/exec','main',1,1);
INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path)
  VALUES('thread-1','repo-1','user-1','One',1,1,1,'main','/tmp/exec-1');
INSERT INTO goals(id,user_id,organization_id,repository_id,slug,title,objective,
                  schedule_json,schedule_state,schedule_max_run_seconds,next_due_at_ms,
                  created_at_ms,updated_at_ms)
  VALUES('goal_abc12345','user-1','','repo-1','nightly','Nightly','Keep CI green',
         '{\"kind\":\"x\"}','enabled',3600,500,1,1);
INSERT INTO runs(id,goal_id,goal_version,user_id,organization_id,repository_id,attempt_no,trigger,
                 thread_id,phase,brief_snapshot,max_run_seconds,report_timestamp_ms,
                 created_at_ms,updated_at_ms)
  VALUES('run-1','goal_abc12345',1,'user-1','','repo-1',1,'schedule','thread-1','running','b',60,1,1,1);
INSERT INTO goal_schedule_decisions(goal_id,decided_at_ms,decision,reason_code,run_id)
  VALUES('goal_abc12345',1,'admitted','ok','run-1');
INSERT INTO goal_schedule_availability(user_id,observed_at_ms) VALUES('user-1',9);
INSERT INTO notifications(id,user_id,organization_id,shape,source,kind,severity,dedupe_key,
                          subject_kind,subject_id,params,item_count,version,occurred_at_ms,observed_at_ms)
  VALUES('n1','user-1','','alert','goals','goals.run.failed','action','goals.run.failed:run-1:2',
         'run','run-1','{\"label\":\"Nightly\",\"goalId\":\"goal_abc12345\"}',1,1,1,1),
        ('n2','user-1','','alert','memory','memory.candidate','info','memory:1','candidate','c1','{}',1,1,1,1);
";

fn at_v62() -> Connection {
    let connection = Connection::open_in_memory().unwrap();
    connection
        .pragma_update(None, "foreign_keys", "ON")
        .unwrap();
    run_through(&connection, 62).unwrap();
    connection.execute_batch(SEED).unwrap();
    connection
}

fn text(connection: &Connection, sql: &str) -> String {
    connection
        .query_row(
            &format!("SELECT CAST(({}) AS TEXT)", sql.trim_end_matches(';')),
            [],
            |row| row.get(0),
        )
        .unwrap()
}

#[test]
fn the_loop_keeps_its_row_under_the_new_names() {
    let connection = at_v62();
    run_through(&connection, 63).unwrap();

    assert_eq!(
        text(
            &connection,
            "SELECT name FROM loops WHERE id='goal_abc12345'"
        ),
        "Nightly"
    );
    assert_eq!(
        text(
            &connection,
            "SELECT goal FROM loops WHERE id='goal_abc12345'"
        ),
        "Keep CI green"
    );
    assert_eq!(
        text(
            &connection,
            "SELECT time_limit_seconds FROM loops WHERE id='goal_abc12345'"
        ),
        "3600"
    );
}

#[test]
fn runs_and_decisions_follow_the_renamed_keys() {
    let connection = at_v62();
    run_through(&connection, 63).unwrap();

    assert_eq!(
        text(&connection, "SELECT loop_id FROM runs WHERE id='run-1'"),
        "goal_abc12345"
    );
    assert_eq!(
        text(
            &connection,
            "SELECT loop_version FROM runs WHERE id='run-1'"
        ),
        "1"
    );
    assert_eq!(
        text(&connection, "SELECT loop_id FROM loop_schedule_decisions"),
        "goal_abc12345"
    );
    assert_eq!(
        text(
            &connection,
            "SELECT observed_at_ms FROM loop_schedule_availability"
        ),
        "9"
    );
}

#[test]
fn the_renamed_foreign_key_still_cascades_a_deleted_loop() {
    let connection = at_v62();
    run_through(&connection, 63).unwrap();

    connection
        .execute("DELETE FROM loops WHERE id='goal_abc12345'", [])
        .unwrap();

    assert_eq!(text(&connection, "SELECT COUNT(*) FROM runs"), "0");
    assert_eq!(
        text(&connection, "SELECT COUNT(*) FROM loop_schedule_decisions"),
        "0"
    );
}

#[test]
fn the_one_live_run_per_loop_index_is_renamed_and_still_partial() {
    let connection = at_v62();
    run_through(&connection, 63).unwrap();

    let names: Vec<String> = connection
        .prepare("SELECT name FROM sqlite_master WHERE type='index' AND name LIKE '%loop%' OR name LIKE '%goal%'")
        .unwrap()
        .query_map([], |row| row.get(0))
        .unwrap()
        .map(Result::unwrap)
        .collect();
    assert!(names.contains(&"runs_live_per_loop_idx".to_string()));
    assert!(names.contains(&"runs_loop_idx".to_string()));
    assert!(names.contains(&"loop_schedule_decisions_loop_idx".to_string()));
    assert!(!names.iter().any(|name| name.contains("goal")), "{names:?}");
    let second_live = connection.execute(
        "INSERT INTO runs(id,loop_id,loop_version,user_id,organization_id,repository_id,attempt_no,
           trigger,thread_id,phase,brief_snapshot,max_run_seconds,report_timestamp_ms,
           created_at_ms,updated_at_ms)
         VALUES('run-2','goal_abc12345',1,'user-1','','repo-1',2,'manual','thread-1','running','b',60,1,1,1)",
        [],
    );
    assert!(second_live.is_err());
}

#[test]
fn goal_notifications_become_loop_notifications_and_others_are_untouched() {
    let connection = at_v62();
    run_through(&connection, 63).unwrap();

    assert_eq!(
        text(
            &connection,
            "SELECT source||'|'||kind||'|'||dedupe_key FROM notifications WHERE id='n1'"
        ),
        "loops|loops.run.failed|loops.run.failed:run-1:2"
    );
    assert_eq!(
        text(
            &connection,
            "SELECT json_extract(params,'$.loopId') FROM notifications WHERE id='n1'"
        ),
        "goal_abc12345"
    );
    assert_eq!(
        text(
            &connection,
            "SELECT COUNT(*) FROM notifications WHERE json_extract(params,'$.goalId') IS NOT NULL"
        ),
        "0"
    );
    assert_eq!(
        text(
            &connection,
            "SELECT source||'|'||kind FROM notifications WHERE id='n2'"
        ),
        "memory|memory.candidate"
    );
}

#[test]
fn the_rename_leaves_a_consistent_database() {
    let connection = at_v62();
    run_through(&connection, 63).unwrap();

    assert_eq!(
        connection
            .prepare("PRAGMA foreign_key_check")
            .unwrap()
            .query_map([], |_| Ok(()))
            .unwrap()
            .count(),
        0
    );
    assert_eq!(
        connection
            .query_row("PRAGMA integrity_check", [], |row| row.get::<_, String>(0))
            .unwrap(),
        "ok"
    );
    assert!(connection.prepare("SELECT 1 FROM goals").is_err());
}
