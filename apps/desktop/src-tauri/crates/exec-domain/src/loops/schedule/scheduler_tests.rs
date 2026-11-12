use std::sync::Arc;

use super::runtime::LoopScheduleRuntime;
use super::scheduler::scheduler_pass;
use crate::store::Store;
use crate::NullEventSink;

fn store_with_one_unreadable_due_loop() -> Arc<Store> {
    let store = Arc::new(Store::open_in_memory().unwrap());
    store
        .lock_connection()
        .unwrap()
        .execute_batch(
            "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('user-1','p@example.test',1,1);
             INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
               VALUES('repository-1','user-1','Exec','local','/tmp/exec','main',1,1);
             INSERT INTO loops(id,user_id,organization_id,repository_id,slug,name,goal,
                               schedule_json,schedule_state,time_limit_seconds,next_due_at_ms,
                               created_at_ms,updated_at_ms)
               VALUES('broken','user-1','','repository-1','broken','Broken','Broken',
                      '{\"times\":[]}','enabled',3600,1,1,1);",
        )
        .unwrap();
    store
}

#[test]
fn an_unreadable_loop_fails_one_pass_then_is_set_aside_instead_of_failing_every_tick() {
    let runtime = tokio::runtime::Runtime::new().unwrap();
    let store = store_with_one_unreadable_due_loop();
    let loops = LoopScheduleRuntime::new();
    let pass = || scheduler_pass(&loops, &NullEventSink, &store, "user-1");

    assert_eq!(runtime.block_on(pass()), Err("unreadable_loops"));
    assert_eq!(
        runtime.block_on(pass()),
        Ok(()),
        "deferred, so the next tick is clean"
    );

    let (state, due): (String, i64) = store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT schedule_state,next_due_at_ms FROM loops WHERE id='broken'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(state, "enabled", "the row itself is never rewritten");
    assert!(
        due > chrono::Utc::now().timestamp_millis(),
        "it is looked at again later, not never"
    );
}
