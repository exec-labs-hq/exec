//! V66 replaces the earlier orchestration design in one step: its rows are
//! gone, its tables are dropped, and its constraints hold. The column
//! inventory is checked in `migrations_v66_inventory_tests.rs`.

use rusqlite::Connection;

use super::*;

/// One row in every table V66 clears or drops, so a missed table fails the
/// migration's own foreign-key check instead of passing on an empty database.
const OLD_DESIGN: &str = "
INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('user-1','a@example.test',1,1);
INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
  VALUES('repo-1','user-1','Exec','local','/tmp/exec','main',1,1);
INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path)
  VALUES('thread-1','repo-1','user-1','One',1,1,1,'main','/tmp/exec-1');
INSERT INTO conversations(id,thread_id,user_id,title,harness_id,created_at,updated_at)
  VALUES('parent-1','thread-1','user-1','One','codex',1,1),
        ('child-1','thread-1','user-1','Child','codex',1,1);
INSERT INTO loops(id,user_id,organization_id,repository_id,slug,name,goal,created_at_ms,updated_at_ms)
  VALUES('loop-1','user-1','','repo-1','nightly','Nightly','Keep CI green',1,1);
INSERT INTO runs(id,loop_id,loop_version,user_id,organization_id,repository_id,attempt_no,trigger,
                 thread_id,parent_conversation_id,phase,brief_snapshot,max_run_seconds,
                 report_timestamp_ms,created_at_ms,updated_at_ms)
  VALUES('run-live','loop-1',1,'user-1','','repo-1',1,'schedule','thread-1','parent-1','running','b',60,1,1,1);
INSERT INTO orchestration_workers(id,run_id,role_id,role_name,planner,mutation_capability,title,task,
                                  state,current_generation,created_at_ms,updated_at_ms,parent_worker_id,role)
  VALUES('root-w','run-live','orchestrator','Orchestrator',0,'read_only','Root','t','active',1,1,1,NULL,'orchestrator'),
        ('child-w','run-live','builtin_investigator','Investigator',0,'read_only','Child','t','active',1,1,1,'root-w','worker');
INSERT INTO orchestration_worker_attempts(worker_id,generation,candidate_position,interface_mode,
                                          harness_id,child_conversation_id,state,may_have_mutated,started_at_ms)
  VALUES('child-w',1,0,'managed','codex','child-1','running',0,1);
INSERT INTO orchestration_worker_observations(worker_id,generation,sequence,observed_at_ms,phase)
  VALUES('child-w',1,1,1,'working');
INSERT INTO orchestration_terminal_runtime_events(worker_id,generation,sequence,event_id,turn_id,
                                                  event_type,event_json,created_at_ms)
  VALUES('child-w',1,1,'e1','t1','turn.started','{}',1);
INSERT INTO orchestration_mailbox(entry_id,worker_id,generation,sequence,kind,payload_text,
                                  idempotency_key,created_at_ms)
  VALUES('m1','child-w',1,1,'progress','x','k1',1);
INSERT INTO orchestration_worker_reports(report_id,worker_id,generation,revision,state,source,kind,
                                         summary,request_id,input_digest,created_at_ms)
  VALUES('r1','child-w',1,1,'current','explicit','final','done','req-1',hex(zeroblob(32)),1);
INSERT INTO orchestration_worker_questions(question_id,worker_id,generation,request_id,input_digest,
                                           question,state,created_at_ms,expires_at_ms)
  VALUES('q1','child-w',1,'req-2',hex(zeroblob(32)),'Which?','pending',1,9);
INSERT INTO orchestration_worker_delivery_outcomes(worker_id,generation,result_source,current_report_id,
                                                   current_report_revision,updated_at_ms)
  VALUES('child-w',1,'explicit','r1',1,1);
INSERT INTO orchestration_processed_requests(run_id,worker_id,request_id,reply_json,created_at_ms)
  VALUES('run-live','child-w','req-3','{}',1);
INSERT INTO orchestration_parent_worker_wakes(run_id,parent_worker_id,last_wake_at_ms,updated_at_ms)
  VALUES('run-live','root-w',1,1);
INSERT INTO orchestration_delegation_receipts(id,run_id,user_id,role_id,state,worker_id,created_at_ms,updated_at_ms)
  VALUES('receipt-1','run-live','user-1','builtin_investigator','started','child-w',1,1);
INSERT INTO orchestration_idempotency(idempotency_key,worker_id,created_at_ms)
  VALUES('idem-1','child-w',1);
INSERT INTO orchestration_stop_operations(operation_id,run_id,target_worker_id,target_generation,
                                          scope,cause,state,target_count,created_at_ms)
  VALUES('op-1','run-live','child-w',1,'worker','user_stopped','pending',1,1);
INSERT INTO orchestration_stop_operation_targets(operation_id,worker_id,generation,may_have_mutated)
  VALUES('op-1','child-w',1,0);
INSERT INTO orchestration_queued_requests(queue_id,user_id,thread_id,parent_conversation_id,role_id,
                                          task,title,created_at_ms,parent_run_id)
  VALUES('queue-1','user-1','thread-1','parent-1','builtin_investigator','Look','Look',1,'run-live');
INSERT INTO worktree_write_lease_fences(thread_id,next_fence) VALUES('thread-1',3);
INSERT INTO worktree_write_leases(thread_id,holder_worker_id,holder_generation,holder_kind,fence,acquired_at_ms)
  VALUES('thread-1','child-w',1,'managed',3,1);
INSERT INTO mcp_conversation_capabilities(conversation_id,token_sha256,user_id,thread_id,run_id,
                                          issued_at_ms,expires_at_ms)
  VALUES('child-1',hex(zeroblob(32)),'user-1','thread-1','run-live',1,9),
        ('parent-1',hex(randomblob(32)),'user-1','thread-1',NULL,1,9);
";

const CLEARED: &[&str] = &[
    "orchestration_workers",
    "orchestration_worker_attempts",
    "orchestration_worker_observations",
    "orchestration_terminal_runtime_events",
    "orchestration_parent_worker_wakes",
    "orchestration_delegation_receipts",
    "orchestration_idempotency",
    "orchestration_stop_operations",
    "orchestration_stop_operation_targets",
    "orchestration_queued_requests",
    "worktree_write_leases",
    "worktree_write_lease_fences",
];

const DROPPED: &[&str] = &[
    "orchestration_mailbox",
    "orchestration_worker_reports",
    "orchestration_worker_questions",
    "orchestration_worker_delivery_outcomes",
    "orchestration_processed_requests",
];

pub(super) fn connection_through(version: i64) -> Connection {
    let connection = Connection::open_in_memory().unwrap();
    connection
        .pragma_update(None, "foreign_keys", "ON")
        .unwrap();
    run_through(&connection, version).unwrap();
    connection
}

fn migrated_from_the_old_design() -> Connection {
    let connection = connection_through(65);
    connection.execute_batch(OLD_DESIGN).unwrap();
    run_through(&connection, 66).unwrap();
    connection
}

fn table_exists(connection: &Connection, table: &str) -> bool {
    connection
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name=?1)",
            [table],
            |row| row.get(0),
        )
        .unwrap()
}

fn count(connection: &Connection, sql: &str) -> i64 {
    connection.query_row(sql, [], |row| row.get(0)).unwrap()
}

#[test]
fn v66_replaces_old_design_rows_with_a_clean_slate() {
    let connection = migrated_from_the_old_design();

    for table in CLEARED {
        assert_eq!(
            count(&connection, &format!("SELECT COUNT(*) FROM {table}")),
            0,
            "{table} must hold no old-design row"
        );
    }
    for table in DROPPED {
        assert!(!table_exists(&connection, table), "{table} must be dropped");
    }
    assert_eq!(
        count(&connection, "SELECT COUNT(*) FROM pragma_foreign_key_check"),
        0
    );

    // Only a capability tied to a Run belonged to the old design.
    assert_eq!(
        count(
            &connection,
            "SELECT COUNT(*) FROM mcp_conversation_capabilities
             WHERE conversation_id='parent-1' AND orchestration='none'"
        ),
        1
    );
    assert_eq!(
        count(
            &connection,
            "SELECT COUNT(*) FROM mcp_conversation_capabilities WHERE run_id IS NOT NULL"
        ),
        0
    );
    // The Run and the conversations are the user's history and stay.
    assert_eq!(
        count(
            &connection,
            "SELECT COUNT(*) FROM runs WHERE id='run-live' AND message_seq=0 AND item_budget=100"
        ),
        1
    );
    assert_eq!(count(&connection, "SELECT COUNT(*) FROM conversations"), 2);
}

fn insert_root(
    connection: &Connection,
    id: &str,
    run: &str,
    path: &str,
) -> rusqlite::Result<usize> {
    connection.execute(
        "INSERT INTO orchestration_workers(id,run_id,role_id,role_name,planner,mutation_capability,
                                           title,task,state,current_generation,created_at_ms,
                                           updated_at_ms,parent_worker_id,role,name,path)
         VALUES(?1,?2,'orchestrator','Orchestrator',0,'read_only','Root','t','active',1,1,1,
                NULL,'worker','root',?3)",
        rusqlite::params![id, run, path],
    )
}

#[test]
fn v66_paths_are_unique_per_run() {
    let connection = migrated_from_the_old_design();
    connection
        .execute_batch(
            "INSERT INTO loops(id,user_id,organization_id,repository_id,slug,name,goal,
                               created_at_ms,updated_at_ms)
               VALUES('loop-2','user-1','','repo-1','weekly','Weekly','Keep docs fresh',1,1);
             INSERT INTO runs(id,loop_id,loop_version,user_id,organization_id,repository_id,attempt_no,
                              trigger,thread_id,parent_conversation_id,phase,brief_snapshot,
                              max_run_seconds,report_timestamp_ms,created_at_ms,updated_at_ms)
             VALUES('run-two','loop-2',1,'user-1','','repo-1',1,'schedule','thread-1','child-1',
                    'running','b',60,1,1,1);",
        )
        .unwrap();

    insert_root(&connection, "w-1", "run-live", "/root").unwrap();
    assert!(
        insert_root(&connection, "w-2", "run-live", "/root").is_err(),
        "a second /root in one run must be refused"
    );
    insert_root(&connection, "w-3", "run-two", "/root").unwrap();
    let deepest = format!("/root{}", "/abcdefghijklmnopqrstuvwxyzabcdef".repeat(4));
    assert_eq!(deepest.len(), 137, "four segments of 32 characters");
    insert_root(&connection, "w-4", "run-two", &deepest).unwrap();
    assert!(
        insert_root(&connection, "w-5", "run-two", &format!("{deepest}x")).is_err(),
        "a path longer than the grammar allows is refused"
    );
}

fn take_lease(connection: &Connection, key: &str) -> rusqlite::Result<usize> {
    connection.execute(
        "INSERT OR IGNORE INTO worktree_write_lease_fences(worktree_key,updated_at_ms) VALUES(?1,1)",
        [key],
    )?;
    connection.execute(
        "INSERT INTO worktree_write_leases(worktree_key,run_id,holder_worker_id,holder_generation,
                                           fence,acquired_at_ms)
         VALUES(?1,'run-live','w-1',1,1,1)",
        [key],
    )
}

#[test]
fn v66_leases_are_exclusive_per_worktree_key_and_independent_across_keys() {
    let connection = migrated_from_the_old_design();
    insert_root(&connection, "w-1", "run-live", "/root").unwrap();

    take_lease(&connection, "thread-1").unwrap();
    assert!(
        take_lease(&connection, "thread-1").is_err(),
        "one writer per worktree key"
    );
    for index in 1..=4 {
        take_lease(&connection, &format!("wt_rsi_{index}")).unwrap();
    }
    assert_eq!(
        count(&connection, "SELECT COUNT(*) FROM worktree_write_leases"),
        5,
        "four RSI child worktrees and the parent write at once"
    );
    assert!(
        connection
            .execute(
                "INSERT INTO worktree_write_leases(worktree_key,run_id,holder_worker_id,
                                                   holder_generation,fence,acquired_at_ms)
                 VALUES('no_fence_row','run-live','w-1',1,1,1)",
                [],
            )
            .is_err(),
        "a lease needs its fence row"
    );
}
