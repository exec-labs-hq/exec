use crate::orchestration::wake::MAX_AUTONOMOUS_WAKES;
use crate::store::tests::store_with_conversation;

#[test]
fn restored_runs_require_human_resume_even_with_outstanding_workers() {
    for anchored in [false, true] {
        let store = store_with_conversation();
        store.lock_connection().unwrap().execute_batch(
            "UPDATE threads SET state='archived',archived_at=1,archive_commit='snapshot' WHERE id='thread-1';
             UPDATE conversations SET state='closed' WHERE id='conversation-1';
             INSERT INTO runs(id,loop_id,user_id,organization_id,repository_id,attempt_no,trigger,thread_id,parent_conversation_id,phase,brief_snapshot,max_run_seconds,report_timestamp_ms,created_at_ms,updated_at_ms)
               VALUES('run-1',NULL,'user-1','','repository-1',1,'chat','thread-1','conversation-1','running','Do work.',3600,1,1,1);
             INSERT INTO orchestration_workers(id,run_id,role_id,role_name,planner,mutation_capability,title,task,state,current_generation,created_at_ms,updated_at_ms)
               VALUES('worker-1','run-1','builtin_reviewer','Reviewer',0,'read_only','Review','Do work.','active',1,1,1);
             INSERT INTO orchestration_worker_attempts(worker_id,generation,candidate_position,interface_mode,harness_id,state,may_have_mutated,started_at_ms)
               VALUES('worker-1',1,0,'managed','codex','running',0,1);"
        ).unwrap();
        if anchored {
            store.anchor_parent_wake("run-1", 1).unwrap();
            store.record_parent_wake("run-1", 0, 0, 2).unwrap();
        }
        store
            .restore_archived_thread("user-1", "thread-1", "snapshot", "/tmp/thread-1")
            .unwrap();
        let paused = || -> (Option<i64>, i64) {
            store
                .lock_connection()
                .unwrap()
                .query_row(
                    "SELECT paused_at_ms,wakes_in_window FROM orchestration_parent_wakes
                     WHERE run_id='run-1'",
                    [],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .unwrap()
        };
        let (paused_at_ms, wakes_in_window) = paused();
        assert!(paused_at_ms.is_some());
        assert!(wakes_in_window >= MAX_AUTONOMOUS_WAKES);

        // The ordinary human resume action releases the existing wake gate.
        let now = chrono::Utc::now().timestamp_millis();
        assert!(store.resume_parent_wakes("run-1", now).unwrap());
        assert_eq!(paused(), (None, 0));
    }
}
