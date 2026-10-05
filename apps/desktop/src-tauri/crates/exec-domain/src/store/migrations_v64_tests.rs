//! V64 gives a session start one durable row per idempotency key and a
//! capability per conversation whose secret is stored only as a hash.

use rusqlite::Connection;

use super::*;

const SEED: &str = "
INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('user-1','a@example.test',1,1);
INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
  VALUES('repo-1','user-1','Exec','local','/tmp/exec','main',1,1);
INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path)
  VALUES('thread-1','repo-1','user-1','One',1,1,1,'main','/tmp/exec-1');
INSERT INTO conversations(id,thread_id,user_id,title,harness_id,created_at,updated_at)
  VALUES('conv-1','thread-1','user-1','One','codex',1,1);
";

fn migrated() -> Connection {
    let connection = Connection::open_in_memory().unwrap();
    connection
        .pragma_update(None, "foreign_keys", "ON")
        .unwrap();
    run_through(&connection, 64).unwrap();
    connection.execute_batch(SEED).unwrap();
    connection
}

fn request(connection: &Connection, key: &str, state: &str) -> rusqlite::Result<usize> {
    connection.execute(
        "INSERT INTO agent_start_requests(idempotency_key,user_id,repository_id,spec_json,spec_sha256,
           thread_id,conversation_id,state,deadline_at_ms,tags,created_at_ms,updated_at_ms)
         VALUES(?1,'user-1','repo-1','{}',?2,'thread-1','conv-1',?3,10,'',1,1)",
        rusqlite::params![key, "a".repeat(64), state],
    )
}

#[test]
fn one_key_is_one_request_and_a_replay_cannot_insert_a_second_row() {
    let connection = migrated();
    request(&connection, "loop-run:r1:1", "accepted").unwrap();
    assert!(request(&connection, "loop-run:r1:1", "accepted").is_err());
    request(&connection, "loop-run:r1:2", "accepted").unwrap();
}

#[test]
fn a_request_has_only_the_states_of_the_machine() {
    let connection = migrated();
    for state in [
        "accepted",
        "workspace_reserved",
        "workspace_ready",
        "session_spawning",
        "session_created",
        "prompt_sending",
        "prompted",
        "failed",
    ] {
        request(&connection, &format!("key-{state}"), state).unwrap();
    }
    assert!(request(&connection, "key-other", "running").is_err());
}

#[test]
fn a_key_and_a_digest_have_bounded_lengths() {
    let connection = migrated();
    assert!(request(&connection, &"k".repeat(129), "accepted").is_err());
    assert!(connection
        .execute(
            "INSERT INTO agent_start_requests(idempotency_key,user_id,repository_id,spec_json,spec_sha256,
               thread_id,conversation_id,state,deadline_at_ms,tags,created_at_ms,updated_at_ms)
             VALUES('short','user-1','repo-1','{}','abc','thread-1','conv-1','accepted',10,'',1,1)",
            [],
        )
        .is_err());
}

#[test]
fn a_capability_is_per_conversation_and_its_hash_is_unique() {
    let connection = migrated();
    let issue = |hash: &str| {
        connection.execute(
            "INSERT INTO mcp_conversation_capabilities(conversation_id,token_sha256,user_id,thread_id,
               issued_at_ms,expires_at_ms) VALUES('conv-1',?1,'user-1','thread-1',1,2)",
            [hash],
        )
    };
    issue(&"b".repeat(64)).unwrap();
    assert!(
        issue(&"c".repeat(64)).is_err(),
        "one capability per conversation"
    );
    assert!(issue("short").is_err(), "the digest is a full SHA-256");
}

#[test]
fn deleting_a_conversation_removes_its_capability() {
    let connection = migrated();
    connection
        .execute(
            "INSERT INTO mcp_conversation_capabilities(conversation_id,token_sha256,user_id,thread_id,
               issued_at_ms,expires_at_ms) VALUES('conv-1',?1,'user-1','thread-1',1,2)",
            ["d".repeat(64)],
        )
        .unwrap();
    connection
        .execute("DELETE FROM conversations WHERE id='conv-1'", [])
        .unwrap();
    let remaining: i64 = connection
        .query_row(
            "SELECT COUNT(*) FROM mcp_conversation_capabilities",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(remaining, 0);
}
