//! Shared fixtures for the pause tests.

use rusqlite::{params, Connection};

use crate::loops::failure::{PauseCode, PauseFacts};
use crate::store::Store;

pub(super) const NOW: i64 = 1_700_000_000_000;

pub(super) fn fixture(schedule_state: Option<&str>, pause_source: Option<&str>) -> Store {
    let store = Store::open_in_memory().unwrap();
    {
        let connection = store.lock_connection().unwrap();
        connection
            .execute_batch(
                "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('user-1','a@example.test',1,1);
                 INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
                   VALUES('repo-1','user-1','Exec','local','/tmp/exec','main',1,1);
                 INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path)
                   VALUES('thread-1','repo-1','user-1','One',1,1,1,'main','/tmp/exec-1');
                 INSERT INTO conversations(id,thread_id,user_id,title,harness_id,created_at,updated_at)
                   VALUES('conv-1','thread-1','user-1','One','codex',1,1);",
            )
            .unwrap();
        connection
            .execute(
                "INSERT INTO loops(id,user_id,organization_id,repository_id,slug,name,goal,schedule_json,
                                   schedule_state,time_limit_seconds,next_due_at_ms,pause_source,created_at_ms,updated_at_ms)
                 VALUES('loop-1','user-1','','repo-1','nightly','Nightly','Keep CI green',
                        ?1,?2,3600,?3,?4,1,1)",
                params![
                    schedule_state.map(|_| r#"{"times":["07:00"],"weekdays":127,"timezone":"UTC"}"#),
                    schedule_state,
                    schedule_state.filter(|state| *state == "enabled").map(|_| NOW + 1000),
                    pause_source,
                ],
            )
            .unwrap();
        connection
            .execute_batch(
                "INSERT INTO runs(id,loop_id,loop_version,user_id,organization_id,repository_id,attempt_no,trigger,
                                  thread_id,parent_conversation_id,phase,brief_snapshot,max_run_seconds,
                                  report_timestamp_ms,created_at_ms,updated_at_ms,pursuit_id)
                   VALUES('run-1','loop-1',1,'user-1','','repo-1',1,'schedule','thread-1','conv-1','running','b',60,1,1,1,'pursuit-1');
                 INSERT INTO run_jobs(run_id,state,created_at_ms,updated_at_ms) VALUES('run-1','queued',1,1);",
            )
            .unwrap();
    }
    store
}

pub(super) fn facts(error: &str) -> PauseFacts {
    PauseFacts {
        agent: Some("Codex".into()),
        error: Some(error.into()),
        ..PauseFacts::default()
    }
}

pub(super) fn text(connection: &Connection, sql: &str) -> String {
    connection
        .query_row(&format!("SELECT CAST(({sql}) AS TEXT)"), [], |row| {
            row.get(0)
        })
        .unwrap_or_else(|_| "NULL".to_string())
}

pub(super) fn pause(
    store: &Store,
    code: PauseCode,
    error: &str,
    now: i64,
) -> crate::store::loops::PauseOutcome {
    store
        .pause_pursuit("user-1", "run-1", code, &facts(error), None, now)
        .unwrap()
}
