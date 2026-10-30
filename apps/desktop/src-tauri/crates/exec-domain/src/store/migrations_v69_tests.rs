//! Upgrade adds reports without touching a single existing message.

use super::v66_tests::connection_through;
use super::*;

const RUN: &str = "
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
    INSERT INTO orchestration_messages(message_id,run_id,run_seq,from_kind,from_path,to_worker_id,
                                      to_path,relation,kind,authority,text,idempotency_key,created_at_ms)
      VALUES('message-1','run',1,'agent','/root','worker','/root','system','status','advisory','hello','k',1);
";

const REPORT: &str = "INSERT INTO orchestration_reports(id,run_id,author_worker_id,author_path,chars,bytes,sha256,created_at_ms)
    VALUES('rpt_00000001','run','worker','/root/a',5,5,'%','1')";

fn sha() -> String {
    "a".repeat(64)
}

#[test]
fn v69_adds_reports_and_leaves_existing_messages_pointing_at_none() {
    let connection = connection_through(68);
    connection.execute_batch(RUN).unwrap();
    assert_eq!(run_through(&connection, 69).unwrap(), [69]);
    let pointer: Option<String> = connection
        .query_row(
            "SELECT report_id FROM orchestration_messages WHERE message_id='message-1'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(pointer, None);
}

#[test]
fn a_report_goes_with_its_run_and_its_body_goes_with_it() {
    let connection = connection_through(69);
    connection.execute_batch(RUN).unwrap();
    connection
        .execute(&REPORT.replace('%', &sha()), [])
        .unwrap();
    connection
        .execute(
            "INSERT INTO orchestration_report_bodies(report_id, body) VALUES('rpt_00000001','hello')",
            [],
        )
        .unwrap();
    let count = |table: &str| -> i64 {
        connection
            .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get(0))
            .unwrap()
    };
    connection
        .execute("DELETE FROM runs WHERE id='run'", [])
        .unwrap();
    assert_eq!(count("orchestration_reports"), 0);
    assert_eq!(count("orchestration_report_bodies"), 0);
}

#[test]
fn a_report_outlives_the_worker_that_wrote_it_and_the_message_that_announced_it() {
    let connection = connection_through(69);
    connection.execute_batch(RUN).unwrap();
    connection
        .execute(&REPORT.replace('%', &sha()), [])
        .unwrap();
    connection
        .execute("DELETE FROM orchestration_messages", [])
        .unwrap();
    connection
        .execute("DELETE FROM orchestration_workers WHERE id='worker'", [])
        .unwrap();
    let author: Option<String> = connection
        .query_row(
            "SELECT author_worker_id FROM orchestration_reports WHERE id='rpt_00000001'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(author, None, "the report stays, with its author's path");
}

#[test]
fn the_database_itself_refuses_an_empty_an_oversized_or_unhashed_report() {
    let connection = connection_through(69);
    connection.execute_batch(RUN).unwrap();
    let insert = |chars: i64, bytes: i64, sha: &str| {
        connection.execute(
            "INSERT INTO orchestration_reports(id,run_id,author_path,chars,bytes,sha256,created_at_ms)
             VALUES(?4,'run','/root',?1,?2,?3,1)",
            params![chars, bytes, sha, format!("rpt_{chars:08}")],
        )
    };
    assert!(insert(0, 0, &sha()).is_err());
    assert!(insert(60_001, 60_001, &sha()).is_err());
    assert!(
        insert(10, 5, &sha()).is_err(),
        "fewer bytes than characters"
    );
    assert!(insert(10, 10, "short").is_err());
    assert!(insert(60_000, 240_000, &sha()).is_ok());
    assert!(connection
        .execute(
            "INSERT INTO orchestration_report_bodies(report_id, body) VALUES('rpt_00060000','')",
            []
        )
        .is_err());
}

#[test]
fn v69_fingerprint_matches_the_frozen_registry() {
    assert_eq!(
        fingerprint(super::super::migration_sql::v69::SQL),
        "c6c00f0ba633042a"
    );
}
