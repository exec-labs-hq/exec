//! A voice call may exist without a chat, and a populated database keeps every call it had.
use super::v66_tests::connection_through;
use super::*;

const FIXTURE: &str = "
INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('u','u@example.test',1,1);
INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
 VALUES('repo','u','Exec','local','/tmp/exec','main',1,1);
INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path)
 VALUES('thread','repo','u','Chat',1,1,1,'main','/tmp/exec');
INSERT INTO conversations(id,thread_id,user_id,title,harness_id,created_at,updated_at)
 VALUES('chat','thread','u','Chat','codex',1,1);
INSERT INTO realtime_sessions(id,conversation_id,user_id,provider,model,voice,started_at,ended_at,end_reason)
 VALUES('first','chat','u','openai','gpt-realtime','ash',10,20,'idle');
INSERT INTO realtime_sessions(id,conversation_id,user_id,provider,model,voice,predecessor_id,started_at)
 VALUES('second','chat','u','openai','gpt-realtime','ash','first',30);
INSERT INTO usage_events(id,request_id,user_id,thread_id,realtime_session_id,capability,path,provider,status,audio_input_ms,created_at,updated_at)
 VALUES('usage','request','u','thread','second','realtime','direct','openai','ok',4200,31,31);
";

fn count(connection: &Connection, sql: &str) -> i64 {
    connection.query_row(sql, [], |row| row.get(0)).unwrap()
}

fn upgraded() -> Connection {
    let connection = connection_through(74);
    connection.execute_batch(FIXTURE).unwrap();
    assert_eq!(run_through(&connection, 75).unwrap(), [75]);
    connection
}

#[test]
fn v75_keeps_every_call_its_chain_and_its_usage() {
    let connection = upgraded();
    type Row = (String, Option<String>, Option<String>, Option<i64>);
    let rows: Vec<Row> = connection
        .prepare("SELECT id,conversation_id,predecessor_id,ended_at FROM realtime_sessions ORDER BY started_at")
        .unwrap()
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    assert_eq!(
        rows,
        [
            ("first".into(), Some("chat".into()), None, Some(20)),
            (
                "second".into(),
                Some("chat".into()),
                Some("first".into()),
                None
            ),
        ]
    );
    assert_eq!(
        count(
            &connection,
            "SELECT audio_input_ms FROM usage_events WHERE realtime_session_id='second'"
        ),
        4200,
        "the usage row still points at its call"
    );
    assert_eq!(
        count(&connection, "SELECT COUNT(*) FROM pragma_foreign_key_check"),
        0
    );
    assert_eq!(
        count(
            &connection,
            "SELECT COUNT(*) FROM sqlite_master WHERE name='realtime_sessions_conversation_idx'"
        ),
        1,
        "the lookup index is restored"
    );
}

#[test]
fn a_call_without_a_chat_is_accepted_but_a_missing_chat_is_still_refused() {
    let connection = upgraded();
    connection
        .execute(
            "INSERT INTO realtime_sessions(id,conversation_id,user_id,provider,model,voice,started_at) \
             VALUES('tasks-call',NULL,'u','openai','gpt-live-1','marin',40)",
            [],
        )
        .unwrap();
    connection
        .execute(
            "INSERT INTO usage_events(id,request_id,user_id,realtime_session_id,capability,path,provider,status,created_at,updated_at) \
             VALUES('usage-2','request-2','u','tasks-call','realtime','direct','openai','ok',41,41)",
            [],
        )
        .unwrap();
    let refused = connection.execute(
        "INSERT INTO realtime_sessions(id,conversation_id,user_id,provider,model,voice,started_at) \
         VALUES('dangling','no-such-chat','u','openai','gpt-live-1','marin',42)",
        [],
    );
    assert!(refused.is_err(), "a named chat must still exist");
}

#[test]
fn a_project_voice_agent_is_one_row_per_person_and_project_and_goes_with_the_project() {
    let connection = upgraded();
    connection
        .execute(
            "INSERT INTO repository_voice_agent VALUES('repo','u','codex',NULL,5)",
            [],
        )
        .unwrap();
    assert!(connection
        .execute(
            "INSERT INTO repository_voice_agent VALUES('repo','u','pi','m',6)",
            []
        )
        .is_err());
    assert!(
        connection
            .execute(
                "INSERT INTO repository_voice_agent VALUES('repo','u','','m',6)",
                []
            )
            .is_err(),
        "an empty agent id is refused"
    );
    connection
        .execute_batch(
            "INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
              VALUES('gone','u','Gone','local','/tmp/gone','main',1,1);
             INSERT INTO repository_voice_agent VALUES('gone','u','codex',NULL,5);
             DELETE FROM repositories WHERE id='gone';",
        )
        .unwrap();
    assert_eq!(
        count(
            &connection,
            "SELECT COUNT(*) FROM repository_voice_agent WHERE repository_id='gone'"
        ),
        0,
        "no voice agent outlives its project"
    );
}
