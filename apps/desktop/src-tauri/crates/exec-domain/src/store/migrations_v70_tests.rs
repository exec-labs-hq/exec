//! Rebuilds preserve all existing execution rows and their foreign-key relationships.
use super::v66_tests::connection_through;
use super::*;

#[test]
fn v70_preserves_live_run_attempt_queue_and_indexes() {
    let connection = connection_through(69);
    connection.execute_batch("
        INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('u','u@example.test',1,1);
        INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
          VALUES('repo','u','Exec','local','/tmp/exec','main',1,1);
        INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path)
          VALUES('thread','repo','u','Chat',1,1,1,'main','/tmp/exec');
        INSERT INTO conversations(id,thread_id,user_id,title,harness_id,created_at,updated_at)
          VALUES('conv','thread','u','Chat','codex',1,1);
        INSERT INTO runs(id,user_id,organization_id,repository_id,attempt_no,trigger,
                         thread_id,parent_conversation_id,phase,brief_snapshot,max_run_seconds,
                         report_timestamp_ms,created_at_ms,updated_at_ms)
          VALUES('run','u','','repo',1,'chat','thread','conv','running','work',60,1,1,1);
        INSERT INTO orchestration_workers(id,run_id,role_id,role_name,planner,mutation_capability,title,
                                         task,state,current_generation,created_at_ms,updated_at_ms,name,path)
          VALUES('worker','run','role','Investigator',0,'read_only','Worker','Work','active',1,1,1,'root','/root');
        INSERT INTO orchestration_worker_attempts(worker_id,generation,candidate_position,interface_mode,harness_id,state,may_have_mutated)
          VALUES('worker',1,0,'managed','codex','running',0);
        INSERT INTO orchestration_queued_requests(queue_id,user_id,thread_id,parent_conversation_id,role_id,task,title,created_at_ms,parent_worker_id,tree_role,parent_run_id)
          VALUES('queue','u','thread','conv','role','Do work','Worker',1,'worker','worker','run');
    ").unwrap();
    assert_eq!(run_through(&connection, 70).unwrap(), [70]);
    let links:(String,String,String)=connection.query_row("SELECT r.parent_conversation_id,a.harness_id,q.parent_run_id
        FROM runs r JOIN orchestration_workers w ON w.run_id=r.id JOIN orchestration_worker_attempts a ON a.worker_id=w.id
        JOIN orchestration_queued_requests q ON q.parent_run_id=r.id WHERE r.id='run'",[],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).unwrap();
    assert_eq!(links, ("conv".into(), "codex".into(), "run".into()));
    assert_eq!(
        connection
            .query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |r| r
                .get::<_, i64>(
                0
            ))
            .unwrap(),
        0
    );
    let duplicate=connection.execute("INSERT INTO runs(id,user_id,organization_id,repository_id,attempt_no,trigger,thread_id,parent_conversation_id,phase,brief_snapshot,max_run_seconds,report_timestamp_ms,created_at_ms,updated_at_ms)
        VALUES('other','u','','repo',2,'chat','thread','conv','running','work',60,1,1,1)",[]);
    assert!(
        duplicate.is_err(),
        "one live run per real conversation is preserved"
    );
}
