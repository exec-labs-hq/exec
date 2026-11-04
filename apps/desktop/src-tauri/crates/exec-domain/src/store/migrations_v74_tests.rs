//! Upgrade a populated previous-schema database without changing its execution records.
use super::v66_tests::connection_through;
use super::*;
use rusqlite::types::Value;

const FIXTURE: &str = "
INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('u','u@example.test',1,1);
INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
 VALUES('repo','u','Exec','local','/tmp/exec','main',1,1);
INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path)
 VALUES('thread','repo','u','Chat',1,1,1,'main','/tmp/exec');
INSERT INTO conversations(id,thread_id,user_id,title,harness_id,created_at,updated_at)
 VALUES('chat','thread','u','Chat','codex',1,1),('manual-parent','thread','u','Manual','codex',1,1);
INSERT INTO loops(id,user_id,organization_id,repository_id,slug,name,goal,created_at_ms,updated_at_ms)
 VALUES('loop','u','','repo','nightly','Nightly','Goal',1,1);
INSERT INTO mcp_clients(connection_id,credential_hash,user_id,organization_id,account_epoch,label,client_kind,project_id,thread_id,workspace_path,policy_json,expires_at_ms,created_at_ms)
 VALUES('client-123',printf('%064d',0),'u','',0,'Client','test','repo','thread','/tmp/exec','{}',999,1);
INSERT INTO mcp_external_sessions(session_id,connection_id,grant_revision,policy_json,expires_at_ms,created_at_ms)
 VALUES('external','client-123',1,'{}',999,1);
INSERT INTO runs(id,loop_id,loop_version,user_id,organization_id,repository_id,attempt_no,trigger,thread_id,parent_conversation_id,phase,brief_snapshot,max_run_seconds,report_timestamp_ms,created_at_ms,updated_at_ms,external_session_id)
 VALUES('schedule','loop',1,'u','','repo',1,'schedule','thread',NULL,'running','schedule',60,1,1,1,NULL),
 ('manual',NULL,NULL,'u','','repo',1,'manual','thread','manual-parent','running','manual',60,1,1,1,NULL),
 ('chat-run',NULL,NULL,'u','','repo',1,'chat','thread','chat','running','chat',60,1,1,1,NULL),
 ('external-run',NULL,NULL,'u','','repo',1,'external_mcp','thread',NULL,'running','external',60,1,1,1,'external');
UPDATE mcp_external_sessions SET run_id='external-run' WHERE session_id='external';
UPDATE runs SET previous_run_id='schedule',pursuit_id='manual',resumes_pursuit_id='schedule' WHERE id='manual';
INSERT INTO mcp_conversation_capabilities(conversation_id,token_sha256,user_id,thread_id,run_id,issued_at_ms,expires_at_ms)
 VALUES('chat',printf('%064d',1),'u','thread','chat-run',1,999);
INSERT INTO mcp_external_work(receipt_id,external_session_id,run_id,native_connection_id,user_id,account_epoch,created_at_ms)
 VALUES('pending','external','external-run','native','u',0,1);
INSERT INTO orchestration_workers(id,run_id,role_id,role_name,planner,mutation_capability,title,task,state,current_generation,created_at_ms,updated_at_ms)
 VALUES('worker','chat-run','role','Investigator',0,'read_only','Worker','Work','active',1,1,1);
INSERT INTO orchestration_worker_attempts(worker_id,generation,candidate_position,interface_mode,harness_id,state,may_have_mutated)
 VALUES('worker',1,0,'managed','codex','running',0);
INSERT INTO orchestration_queued_requests(queue_id,user_id,thread_id,parent_conversation_id,role_id,task,title,created_at_ms,parent_worker_id,parent_run_id)
 VALUES('queue','u','thread','chat','role','Work','Work',1,'worker','chat-run');
INSERT INTO user_mcp_conversations VALUES('chat','u');
";

fn rows(db: &rusqlite::Connection, sql: &str) -> Vec<Vec<Value>> {
    let mut statement = db.prepare(sql).unwrap();
    let count = statement.column_count();
    statement
        .query_map([], |row| (0..count).map(|i| row.get(i)).collect())
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap()
}

fn upgraded() -> rusqlite::Connection {
    let db = connection_through(71);
    db.execute_batch(FIXTURE).unwrap();
    assert_eq!(run_through(&db, 74).unwrap(), [72, 73, 74]);
    db
}

#[test]
fn personal_v74_preserves_old_rows_indexes_triggers_and_foreign_keys() {
    let db = connection_through(71);
    db.execute_batch(FIXTURE).unwrap();
    let temporary = tempfile::tempdir().unwrap();
    let fixture = temporary.path().join("previous-v71.sqlite");
    db.execute("VACUUM INTO ?1", [fixture.to_str().unwrap()])
        .unwrap();
    drop(db);
    let db = rusqlite::Connection::open(fixture).unwrap();
    db.pragma_update(None, "foreign_keys", "ON").unwrap();
    let tables = [
        "runs",
        "orchestration_workers",
        "orchestration_worker_attempts",
        "orchestration_queued_requests",
        "mcp_clients",
        "mcp_external_sessions",
        "mcp_external_work",
        "mcp_conversation_capabilities",
        "user_mcp_conversations",
    ];
    let before: Vec<_> = tables
        .iter()
        .map(|table| rows(&db, &format!("SELECT * FROM {table} ORDER BY 1")))
        .collect();
    let schema = rows(&db,"SELECT type,name,sql FROM sqlite_master WHERE (tbl_name='runs' AND type='index') OR type='trigger' ORDER BY name");
    assert_eq!(run_through(&db, 74).unwrap(), [72, 73, 74]);
    for (table, expected) in tables.iter().zip(before) {
        assert_eq!(
            rows(&db, &format!("SELECT * FROM {table} ORDER BY 1")),
            expected,
            "{table}"
        );
    }
    let after_schema = rows(&db,"SELECT type,name,sql FROM sqlite_master WHERE (tbl_name='runs' AND type='index') OR type='trigger' ORDER BY name");
    // V72 adds navigation triggers; every pre-existing object stays byte-for-byte intact.
    for object in schema {
        assert!(
            after_schema.contains(&object),
            "old schema object changed: {object:?}"
        );
    }
    assert!(rows(&db, "PRAGMA foreign_key_check").is_empty());
    assert!(
        db.execute("DELETE FROM runs WHERE id='external-run'", [])
            .is_err(),
        "unfinished external work retains its Run"
    );
}

#[test]
fn personal_v74_allows_only_chat_runs_without_a_repository_and_valid_purpose() {
    let db = upgraded();
    db.execute_batch("INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path,kind)
        VALUES('task-a',NULL,'u','Task A',1,1,1,'','/tmp/task-a','task'),('task-b',NULL,'u','Task B',1,1,1,'','/tmp/task-b','task');
        INSERT INTO conversations(id,thread_id,user_id,title,harness_id,created_at,updated_at,purpose)
        VALUES('personal','task-a','u','Personal','codex',1,1,'personal');").unwrap();
    assert!(db
        .execute(
            "UPDATE conversations SET purpose='other' WHERE id='personal'",
            []
        )
        .is_err());
    db.execute_batch("INSERT INTO runs(id,user_id,organization_id,repository_id,attempt_no,trigger,thread_id,parent_conversation_id,phase,brief_snapshot,max_run_seconds,report_timestamp_ms,created_at_ms,updated_at_ms)
        VALUES('personal-run','u','',NULL,1,'chat','task-a','personal','running','Work',60,1,1,1);").unwrap();
    assert!(db.execute("INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path,kind) VALUES('bad',NULL,'u','Bad',1,1,1,'main','/tmp/bad','repository')", []).is_err());
    for trigger in ["schedule", "manual", "external_mcp"] {
        assert!(db
            .execute(
                "UPDATE runs SET trigger=?1 WHERE id='personal-run'",
                [trigger]
            )
            .is_err());
    }
    assert!(db
        .execute(
            "UPDATE runs SET item_budget=10001 WHERE id='personal-run'",
            []
        )
        .is_err());
    assert!(db
        .execute(
            "UPDATE runs SET phase='settled' WHERE id='personal-run'",
            []
        )
        .is_err());
    assert!(db.execute("INSERT INTO runs(id,user_id,organization_id,repository_id,attempt_no,trigger,thread_id,parent_conversation_id,phase,brief_snapshot,max_run_seconds,report_timestamp_ms,created_at_ms,updated_at_ms)
        VALUES('duplicate','u','',NULL,2,'chat','task-a','personal','running','Work',60,1,1,1)", []).is_err());
}

#[test]
fn personal_v74_preserves_permanent_connected_tool_revocation() {
    let db = upgraded();
    db.execute("UPDATE runs SET trigger='manual' WHERE id='chat-run'", [])
        .unwrap();
    assert!(rows(&db, "SELECT * FROM user_mcp_conversations").is_empty());
    db.execute("UPDATE runs SET trigger='chat' WHERE id='chat-run'", [])
        .unwrap();
    assert!(rows(&db, "SELECT * FROM user_mcp_conversations").is_empty());
    db.execute_batch("INSERT INTO user_mcp_conversations VALUES('chat','u');
       INSERT INTO runs(id,user_id,organization_id,repository_id,attempt_no,trigger,thread_id,parent_conversation_id,phase,outcome,brief_snapshot,max_run_seconds,report_timestamp_ms,created_at_ms,updated_at_ms)
       VALUES('automation','u','','repo',2,'manual','thread','chat','settled','stopped','Work',60,1,1,1);").unwrap();
    assert!(rows(&db, "SELECT * FROM user_mcp_conversations").is_empty());
    db.execute("DELETE FROM runs WHERE id='automation'", [])
        .unwrap();
    assert!(rows(&db, "SELECT * FROM user_mcp_conversations").is_empty());
}

#[test]
fn personal_v74_creation_hash_accepts_project_and_personal_hex() {
    let db = upgraded();
    assert!(rows(&db, "SELECT creation_request_hash FROM conversations")
        .iter()
        .all(|r| r[0] == Value::Null));
    db.execute(
        "UPDATE conversations SET purpose='personal',creation_request_hash=?1 WHERE id='chat'",
        ["a".repeat(64)],
    )
    .unwrap();
    for invalid in ["a".repeat(63), "a".repeat(65), "z".repeat(64)] {
        assert!(db
            .execute(
                "UPDATE conversations SET creation_request_hash=?1 WHERE id='chat'",
                [invalid]
            )
            .is_err());
    }
    db.execute("UPDATE conversations SET purpose=NULL WHERE id='chat'", [])
        .unwrap();
    db.execute(
        "UPDATE conversations SET creation_request_hash=?1 WHERE id='manual-parent'",
        ["b".repeat(64)],
    )
    .unwrap();
}
