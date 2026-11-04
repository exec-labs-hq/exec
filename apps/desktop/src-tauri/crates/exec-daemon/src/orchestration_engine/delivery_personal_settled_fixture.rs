use super::*;
use crate::orchestration_engine::tests::{item, result_msg, setup, Harness, NOW};
use exec_domain::orchestration::service::{DelegateRequest, Ending};

pub(super) fn case(personal: bool) -> (Harness, String, String) {
    let h = setup();
    if personal {
        h.store
            .lock_connection()
            .unwrap()
            .execute_batch(
                "UPDATE threads SET repository_id=NULL,kind='task',branch='' WHERE id='thread-1';
             UPDATE runs SET repository_id=NULL WHERE parent_conversation_id='conv-root';
             UPDATE conversations SET purpose='personal' WHERE id='conv-root';",
            )
            .unwrap();
    }
    let out = h
        .service
        .delegate(
            &h.root_conv,
            &DelegateRequest {
                items: vec![item("child", "Find the answer")],
                window: Some(1),
            },
            NOW,
        )
        .unwrap();
    h.engine.tick(NOW + 1).unwrap();
    let worker = out.receipts[0].worker_id.clone();
    let conversation = h.store.lock_connection().unwrap().query_row(
        "SELECT child_conversation_id FROM orchestration_worker_attempts WHERE worker_id=?1 AND generation=1",
        [&worker], |row|row.get(0),
    ).unwrap();
    h.managed.prompts.lock().unwrap().clear();
    park(&h);
    (h, worker, conversation)
}

pub(super) fn park(h: &Harness) {
    h.store.lock_connection().unwrap().execute(
        "UPDATE orchestration_workers SET turn_phase='waiting' WHERE run_id=?1 AND parent_worker_id IS NULL",
        [&h.run_id],
    ).unwrap();
}

pub(super) fn result(h: &Harness, cid: &str) -> String {
    h.service
        .send(
            cid,
            &result_msg("explicit-result", "The answer is ready"),
            None,
            NOW + 2,
        )
        .unwrap()
        .delivered[0]
        .message
        .message_id
        .clone()
}

pub(super) fn settle(h: &Harness, worker: &str, ending: Ending, now: i64) -> String {
    assert!(h.service.finalize(worker, 1, ending, now).unwrap().ended);
    h.store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT message_id FROM orchestration_messages WHERE idempotency_key=?1",
            [format!("settled:{worker}:1")],
            |r| r.get(0),
        )
        .unwrap()
}

pub(super) fn delivery(h: &Harness, id: &str) -> PendingDelivery {
    delivery_by_id(&h.store, id).unwrap().unwrap()
}

pub(super) fn spent(h: &Harness) -> i64 {
    h.store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT wakes_in_window FROM orchestration_parent_wakes WHERE run_id=?1",
            [&h.run_id],
            |r| r.get(0),
        )
        .unwrap_or(0)
}

/// Seed settled native history without creating hundreds of physical harnesses.
pub(super) fn clone_receipt(h: &Harness, worker: &str, result: &str, notice: &str, index: i64) {
    let db = h.store.lock_connection().unwrap();
    let clone = format!("settled-child-{index}");
    db.execute(
        "INSERT INTO orchestration_workers(id,run_id,role_id,role_name,planner,mutation_capability,
         title,task,state,current_generation,created_at_ms,updated_at_ms,parent_worker_id,role,name,path)
         SELECT ?2,run_id,role_id,role_name,planner,mutation_capability,title,task,state,
         current_generation,created_at_ms,updated_at_ms,parent_worker_id,role,?2,'/root/'||?2
         FROM orchestration_workers WHERE id=?1",(worker,&clone),
    ).unwrap();
    db.execute(
        "INSERT INTO orchestration_worker_attempts(worker_id,generation,candidate_position,
         interface_mode,harness_id,state,may_have_mutated,ended_at_ms)
         VALUES(?1,1,0,'managed','codex','succeeded',0,?2)",
        (&clone, NOW + 2_003),
    )
    .unwrap();
    for (source, is_notice) in [(result, false), (notice, true)] {
        db.execute(
            "UPDATE runs SET message_seq=message_seq+1 WHERE id=?1",
            [&h.run_id],
        )
        .unwrap();
        db.execute(
            "INSERT INTO orchestration_messages(message_id,run_id,run_seq,from_kind,from_worker_id,
             from_generation,from_path,to_worker_id,to_path,relation,kind,authority,text,
             artifacts_json,idempotency_key,outcome,result_source,event,about_worker_id,
             delivered_at_ms,lane,created_at_ms)
             SELECT ?2,run_id,(SELECT message_seq FROM runs WHERE id=run_id),from_kind,
             CASE WHEN ?3 THEN NULL ELSE ?4 END,from_generation,
             CASE WHEN ?3 THEN 'system' ELSE '/root/'||?4 END,to_worker_id,to_path,relation,
             kind,authority,text,artifacts_json,
             CASE WHEN ?3 THEN 'settled:'||?4||':1' ELSE 'result:'||?4 END,
             outcome,result_source,event,CASE WHEN ?3 THEN ?4 ELSE NULL END,
             delivered_at_ms,lane,created_at_ms FROM orchestration_messages WHERE message_id=?1",
            (
                source,
                format!("clone-msg-{index}-{is_notice}"),
                is_notice,
                &clone,
            ),
        )
        .unwrap();
    }
}
