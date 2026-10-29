//! Upgrade preserves retained accepted sends while starting bounded event retention.

use super::v66_tests::connection_through;
use super::*;

#[test]
fn v67_backfills_only_current_agent_sends_and_cascades_with_the_run() {
    let connection = connection_through(66);
    connection.execute_batch("
        INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('u','u@example.test',1,1);
        INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
          VALUES('repo','u','Exec','local','/tmp/exec','main',1,1);
        INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path)
          VALUES('thread','repo','u','Chat',1,1,1,'main','/tmp/exec');
        INSERT INTO conversations(id,thread_id,user_id,title,harness_id,created_at,updated_at)
          VALUES('conv','thread','u','Chat','codex',1,1);
        INSERT INTO loops(id,user_id,organization_id,repository_id,slug,name,goal,created_at_ms,updated_at_ms)
          VALUES('loop','u','','repo','loop','Loop','Work',1,1);
        INSERT INTO runs(id,loop_id,loop_version,user_id,organization_id,repository_id,attempt_no,trigger,
                         thread_id,parent_conversation_id,phase,brief_snapshot,max_run_seconds,
                         report_timestamp_ms,created_at_ms,updated_at_ms)
          VALUES('run','loop',1,'u','','repo',1,'schedule','thread','conv','running','b',60,1,1,1);
        INSERT INTO orchestration_workers(id,run_id,role_id,role_name,planner,mutation_capability,title,
                                         task,state,current_generation,created_at_ms,updated_at_ms,name,path)
          VALUES('worker','run','builtin_investigator','Investigator',0,'read_only','Worker','Work',
                 'active',1,1,1,'root','/root');
    ").unwrap();
    let now: i64 = connection
        .query_row(
            "SELECT CAST(strftime('%s','now') AS INTEGER) * 1000",
            [],
            |r| r.get(0),
        )
        .unwrap();
    for (seq, kind, at) in [
        (1, "agent", now),
        (2, "agent", now - 120_000),
        (3, "system", now),
    ] {
        connection.execute("INSERT INTO orchestration_messages(message_id,run_id,run_seq,from_kind,from_path,
          to_worker_id,to_path,relation,kind,authority,text,idempotency_key,created_at_ms)
          VALUES(?1,'run',?2,?3,'/root','worker','/root','system','status','advisory','hello',?1,?4)",
          params![format!("message-{seq}"),seq,kind,at]).unwrap();
    }
    assert_eq!(run_through(&connection, 67).unwrap(), [67]);
    let count = || {
        connection
            .query_row("SELECT COUNT(*) FROM orchestration_send_events", [], |r| {
                r.get::<_, i64>(0)
            })
            .unwrap()
    };
    assert_eq!(count(), 1, "only recent accepted agent messages count");
    connection
        .execute("DELETE FROM runs WHERE id = 'run'", [])
        .unwrap();
    assert_eq!(count(), 0);
}

#[test]
fn v67_fingerprint_matches_the_frozen_registry() {
    assert_eq!(
        fingerprint(super::super::migration_sql::v67::SQL),
        "8ea481e5d7c18ed4"
    );
}
