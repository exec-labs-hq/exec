use rusqlite::Connection;

use super::*;

fn fixture() -> Connection {
    let connection = Connection::open_in_memory().unwrap();
    connection
        .pragma_update(None, "foreign_keys", "ON")
        .unwrap();
    run(&connection).unwrap();
    connection
        .execute_batch(
            "\
             INSERT INTO users(id,email,updated_at,last_seen_at)
             VALUES('user-1','person@example.test',1,1);
             INSERT INTO repositories(
               id,user_id,name,origin,path,base_branch,created_at,updated_at
             ) VALUES('repository-1','user-1','Exec','local','/tmp/exec','main',1,1);
             INSERT INTO threads(
               id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path
             ) VALUES('thread-1','repository-1','user-1','Thread',1,1,1,'main','/tmp/exec-thread');
             INSERT INTO goals(
               id,user_id,organization_id,repository_id,slug,title,created_at_ms,updated_at_ms
             ) VALUES('goal-1','user-1','organization-1','repository-1','goal-1','Goal',1,1);",
        )
        .unwrap();
    connection
}

fn insert_live_run(connection: &Connection, id: &str, attempt_no: i64) {
    connection
        .execute(
            "\
             INSERT INTO runs(
               id,goal_id,goal_version,user_id,organization_id,repository_id,attempt_no,trigger,thread_id,
               phase,brief_snapshot,max_run_seconds,report_timestamp_ms,created_at_ms,updated_at_ms
             ) VALUES(
               ?1,'goal-1',1,'user-1','organization-1','repository-1',?2,'chat','thread-1',
               'running','Objective',60,1,1,1
             )",
            rusqlite::params![id, attempt_no],
        )
        .unwrap();
}

#[test]
fn one_live_run_per_goal_is_enforced() {
    let connection = fixture();
    insert_live_run(&connection, "run-1", 1);

    let error = connection.execute(
        "\
         INSERT INTO runs(
           id,goal_id,goal_version,user_id,organization_id,repository_id,attempt_no,trigger,thread_id,
           phase,brief_snapshot,max_run_seconds,report_timestamp_ms,created_at_ms,updated_at_ms
         ) VALUES(
           'run-2','goal-1',1,'user-1','organization-1','repository-1',2,'chat','thread-1',
           'running','Objective',60,1,1,1
         )",
        [],
    );

    assert!(error.is_err());
}

#[test]
fn live_parent_index_is_partial() {
    let connection = fixture();
    let index_sql: String = connection
        .query_row(
            "SELECT sql FROM sqlite_master WHERE type = 'index' AND name = 'runs_live_parent_idx'",
            [],
            |row| row.get(0),
        )
        .unwrap();

    assert!(index_sql.contains("WHERE phase <> 'settled' AND parent_conversation_id IS NOT NULL"));
}
