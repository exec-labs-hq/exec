//! V65 adds the pursuit, budget, agent, pause, and report columns without
//! moving a row, and rewrites each stored schedule from one time to a list.

use rusqlite::Connection;

use super::*;

const SEED: &str = "
INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('user-1','a@example.test',1,1);
INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
  VALUES('repo-1','user-1','Exec','local','/tmp/exec','main',1,1);
INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path)
  VALUES('thread-1','repo-1','user-1','One',1,1,1,'main','/tmp/exec-1');
INSERT INTO conversations(id,thread_id,user_id,title,harness_id,created_at,updated_at)
  VALUES('parent-1','thread-1','user-1','One','codex',1,1);
INSERT INTO loops(id,user_id,organization_id,repository_id,slug,name,goal,schedule_json,
                  schedule_state,time_limit_seconds,next_due_at_ms,created_at_ms,updated_at_ms)
  VALUES('loop-1','user-1','','repo-1','nightly','Nightly','Keep CI green',
         '{\"localTime\":\"07:30\",\"weekdays\":31,\"timezone\":\"Asia/Kolkata\"}','enabled',3600,500,1,1),
        ('loop-2','user-1','','repo-1','manual','Manual','Do it',NULL,NULL,NULL,NULL,1,1);
INSERT INTO runs(id,loop_id,loop_version,user_id,organization_id,repository_id,attempt_no,trigger,
                 thread_id,parent_conversation_id,phase,brief_snapshot,max_run_seconds,
                 report_timestamp_ms,created_at_ms,updated_at_ms)
  VALUES('run-live','loop-1',1,'user-1','','repo-1',1,'schedule','thread-1','parent-1','running','b',60,1,1,1);
INSERT INTO orchestration_queued_requests(queue_id,user_id,thread_id,parent_conversation_id,role_id,
                                          task,title,created_at_ms)
  VALUES('queue-1','user-1','thread-1','parent-1','builtin_investigator','Look','Look',1);
";

fn migrated() -> Connection {
    let connection = Connection::open_in_memory().unwrap();
    connection
        .pragma_update(None, "foreign_keys", "ON")
        .unwrap();
    run_through(&connection, 64).unwrap();
    connection.execute_batch(SEED).unwrap();
    run_through(&connection, 65).unwrap();
    connection
}

fn text(connection: &Connection, sql: &str) -> String {
    connection
        .query_row(&format!("SELECT CAST(({sql}) AS TEXT)"), [], |row| {
            row.get(0)
        })
        .unwrap()
}

#[test]
fn a_stored_schedule_keeps_its_time_as_a_list() {
    let connection = migrated();
    let schedule = text(
        &connection,
        "SELECT schedule_json FROM loops WHERE id='loop-1'",
    );
    let value: serde_json::Value = serde_json::from_str(&schedule).unwrap();
    assert_eq!(
        value,
        serde_json::json!({"times":["07:30"],"weekdays":31,"timezone":"Asia/Kolkata"})
    );
    assert_eq!(
        text(
            &connection,
            "SELECT COALESCE(schedule_json,'none') FROM loops WHERE id='loop-2'"
        ),
        "none"
    );
}

#[test]
fn existing_loops_get_safe_defaults_and_no_agent() {
    let connection = migrated();
    let defaults = text(
        &connection,
        "SELECT COALESCE(harness_id,'-')||'|'||plan_policy||'|'||delete_workspace_on_achieved||'|'||
                COALESCE(completed_at_ms,'-') FROM loops WHERE id='loop-1'",
    );
    assert_eq!(defaults, "-|agent|1|-");
}

#[test]
fn runs_get_pursuit_columns_and_an_earlier_run_is_a_pursuit_of_one() {
    let connection = migrated();
    let row = text(
        &connection,
        "SELECT COALESCE(pursuit_id,'-')||'|'||start_attempt||'|'||reminder_count||'|'||
                COALESCE(children_closed_at_ms,'-')||'|'||COALESCE(verdict,'-') FROM runs",
    );
    assert_eq!(
        row, "run-live|0|0|-|-",
        "an earlier Loop Run is a pursuit of one"
    );
}

#[test]
fn a_queued_child_is_tied_to_the_live_parent_run() {
    let connection = migrated();
    assert_eq!(
        text(
            &connection,
            "SELECT parent_run_id FROM orchestration_queued_requests"
        ),
        "run-live"
    );
}

#[test]
fn a_verdict_and_a_reminder_count_are_bounded() {
    let connection = migrated();
    assert!(connection
        .execute("UPDATE runs SET verdict='done'", [])
        .is_err());
    assert!(connection
        .execute("UPDATE runs SET reminder_count=3", [])
        .is_err());
    assert!(connection
        .execute("UPDATE runs SET verdict_summary=?1", ["x".repeat(4097)])
        .is_err());
    connection
        .execute("UPDATE runs SET verdict='achieved', reminder_count=2", [])
        .unwrap();
}

#[test]
fn a_report_is_stored_once_per_run_and_follows_its_run() {
    let connection = migrated();
    let insert = || {
        connection.execute(
            "INSERT INTO loop_run_reports(run_id,markdown,created_at_ms) VALUES('run-live','# Done',1)",
            [],
        )
    };
    insert().unwrap();
    assert!(insert().is_err());
    connection
        .execute("DELETE FROM runs WHERE id='run-live'", [])
        .unwrap();
    assert_eq!(
        text(&connection, "SELECT COUNT(*) FROM loop_run_reports"),
        "0"
    );
}

#[test]
fn events_are_ordered_per_run_and_text_is_bounded() {
    let connection = migrated();
    let insert = |seq: i64, text: &str| {
        connection.execute(
            "INSERT INTO loop_run_events(run_id,seq,at_ms,kind,text) VALUES('run-live',?1,1,'note',?2)",
            rusqlite::params![seq, text],
        )
    };
    insert(1, "first").unwrap();
    assert!(insert(1, "again").is_err());
    assert!(insert(2, &"x".repeat(401)).is_err());
}

#[test]
fn a_thread_can_be_marked_as_a_loop_workspace_and_clears_when_the_loop_goes() {
    let connection = migrated();
    connection
        .execute(
            "UPDATE threads SET loop_id='loop-1' WHERE id='thread-1'",
            [],
        )
        .unwrap();
    connection
        .execute("DELETE FROM loops WHERE id='loop-1'", [])
        .unwrap();
    assert_eq!(
        text(
            &connection,
            "SELECT COALESCE(loop_id,'cleared') FROM threads WHERE id='thread-1'"
        ),
        "cleared"
    );
}

#[test]
fn the_migration_leaves_a_consistent_database() {
    let connection = migrated();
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
}
