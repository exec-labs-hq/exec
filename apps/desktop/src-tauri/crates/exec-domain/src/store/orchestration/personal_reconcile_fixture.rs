use crate::store::orchestration::message_fixture::{swarm, Swarm, NOW};

pub(super) fn live(personal: bool, mutating: bool) -> Swarm {
    let s = swarm();
    {
        let db = s.store.lock_connection().unwrap();
        if personal {
            db.execute_batch(
                "UPDATE threads SET kind='task',repository_id=NULL,branch='';
                UPDATE runs SET repository_id=NULL;
                UPDATE conversations SET purpose='personal' WHERE id='conversation-1';",
            )
            .unwrap();
        }
        db.execute(
            "UPDATE orchestration_workers SET mutation_capability=?2 WHERE id=?1",
            (&s.a.id, if mutating { "mutating" } else { "read_only" }),
        )
        .unwrap();
        db.execute("INSERT INTO conversations(id,thread_id,user_id,title,harness_id,title_source,created_at,updated_at)
            VALUES('child-chat','thread-1','user-1','Child','codex','generated',1,1)",[]).unwrap();
        db.execute(
            "INSERT INTO orchestration_worker_attempts(worker_id,generation,candidate_position,
            interface_mode,harness_id,state,may_have_mutated)
            VALUES(?1,1,0,'managed','codex','admitting',0)",
            [&s.a.id],
        )
        .unwrap();
    }
    // The real bind records possible mutation before the first physical prompt.
    s.store
        .bind_worker_attempt(&s.a.id, 1, Some("child-chat"), None, NOW + 1)
        .unwrap();
    s
}

pub(super) fn boot(s: &Swarm) -> super::Reconciled {
    // Production boot.rs runs these in exactly this order before any engine tick.
    let reconciled = s.store.orchestration_reconcile(NOW + 10).unwrap();
    s.store
        .reconcile_orchestration_on_startup(NOW + 10)
        .unwrap();
    reconciled
}

pub(super) fn current(s: &Swarm) -> (i64, String, Option<String>, bool) {
    s.store.lock_connection().unwrap().query_row(
        "SELECT worker.current_generation,attempt.state,attempt.failure_code,attempt.may_have_mutated
         FROM orchestration_workers worker JOIN orchestration_worker_attempts attempt
         ON attempt.worker_id=worker.id AND attempt.generation=worker.current_generation
         WHERE worker.id=?1",[&s.a.id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?)),
    ).unwrap()
}

pub(super) fn delegate_after_restart(s: &Swarm) -> String {
    use crate::orchestration::delegate_item::DelegateItem;
    use crate::orchestration::service::{DelegateRequest, OrchestrationService};
    use crate::orchestration::service_fixture::ports;
    use crate::orchestration::types::SwarmIsolation;
    let (ports, _) = ports(&s.store);
    let service = OrchestrationService::new(s.store.clone(), ports);
    let request = DelegateRequest {
        items: vec![DelegateItem {
            name: Some("after_restart".into()),
            role: Some("investigator".into()),
            spec: None,
            task: "Review the interrupted findings.".into(),
            title: None,
            agent: Some("codex".into()),
            isolation: SwarmIsolation::Shared,
            base_commit_sha: None,
            depends_on: vec![],
            key: None,
        }],
        window: Some(1),
    };
    let first = service
        .delegate("conversation-1", &request, NOW + 12)
        .unwrap();
    let replay = service
        .delegate("conversation-1", &request, NOW + 13)
        .unwrap();
    assert_eq!(first.receipts[0].worker_id, replay.receipts[0].worker_id);
    assert_eq!(first.receipts, replay.receipts);
    first.receipts[0].worker_id.clone()
}

pub(super) fn nested(personal: bool) -> Swarm {
    let s = live(personal, true);
    {
        let db = s.store.lock_connection().unwrap();
        db.execute("UPDATE conversations SET native_session_id='saved-native-id',adapter_version='test',state='idle' WHERE id='conversation-1'",[]).unwrap();
        db.execute(
            "UPDATE orchestration_workers SET role='orchestrator',created_at_ms=1 WHERE id=?1",
            [&s.a.id],
        )
        .unwrap();
        db.execute(
            "UPDATE orchestration_workers SET created_at_ms=2 WHERE id=?1",
            [&s.leaf.id],
        )
        .unwrap();
        db.execute("UPDATE orchestration_workers SET parent_worker_id=?2,path='/root/a/b',created_at_ms=3 WHERE id=?1",(&s.b.id,&s.a.id)).unwrap();
        db.execute("INSERT INTO conversations(id,thread_id,user_id,title,harness_id,title_source,created_at,updated_at)
            VALUES('leaf-chat','thread-1','user-1','Leaf','codex','generated',1,1)",[]).unwrap();
        for worker in [&s.leaf.id, &s.b.id] {
            db.execute(
                "INSERT INTO orchestration_worker_attempts(worker_id,generation,candidate_position,
                interface_mode,harness_id,state,may_have_mutated)
                VALUES(?1,1,0,'managed','codex','admitting',0)",
                [worker],
            )
            .unwrap();
        }
    }
    s.store
        .bind_worker_attempt(&s.leaf.id, 1, Some("leaf-chat"), None, NOW + 2)
        .unwrap();
    s
}

pub(super) fn attempt(s: &Swarm, worker: &str) -> (i64, String, Option<String>, i64) {
    s.store.lock_connection().unwrap().query_row(
        "SELECT worker.current_generation,attempt.state,attempt.failure_code,
          (SELECT COUNT(*) FROM orchestration_worker_attempts WHERE worker_id=worker.id)
         FROM orchestration_workers worker JOIN orchestration_worker_attempts attempt
           ON attempt.worker_id=worker.id AND attempt.generation=worker.current_generation WHERE worker.id=?1",
        [worker],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?)),
    ).unwrap()
}

pub(super) fn reverse_order(s: &Swarm) {
    let db = s.store.lock_connection().unwrap();
    for (worker, created) in [(&s.leaf.id, 1), (&s.b.id, 2), (&s.a.id, 3)] {
        db.execute(
            "UPDATE orchestration_workers SET created_at_ms=?2 WHERE id=?1",
            (worker, created),
        )
        .unwrap();
    }
}

pub(super) fn exhausted_readonly(personal: bool) -> Swarm {
    use crate::orchestration::delegation_policy::MAX_ATTEMPT_RETRIES;
    let s = readonly_retries(personal, MAX_ATTEMPT_RETRIES);
    reverse_order(&s);
    s
}

pub(super) fn readonly_retries(personal: bool, retry_count: i64) -> Swarm {
    let s = nested(personal);
    let generation = retry_count + 1;
    {
        let db = s.store.lock_connection().unwrap();
        db.execute("UPDATE orchestration_workers SET mutation_capability='read_only',retry_count=?2,current_generation=?3 WHERE id=?1",
            (&s.a.id,retry_count,generation)).unwrap();
        db.execute("UPDATE orchestration_worker_attempts SET may_have_mutated=0,state='failed',failure_code='lost',ended_at_ms=?2 WHERE worker_id=?1",
            (&s.a.id,NOW+1)).unwrap();
        for previous in 2..generation {
            db.execute(
                "INSERT INTO orchestration_worker_attempts(worker_id,generation,candidate_position,
                interface_mode,harness_id,state,failure_code,may_have_mutated,ended_at_ms)
                VALUES(?1,?2,0,'managed','codex','failed','lost',0,?3)",
                (&s.a.id, previous, NOW + previous),
            )
            .unwrap();
        }
        db.execute("INSERT INTO orchestration_worker_attempts(worker_id,generation,candidate_position,
            interface_mode,harness_id,state,may_have_mutated) VALUES(?1,?2,0,'managed','codex','admitting',0)",
            (&s.a.id,generation)).unwrap();
    }
    s.store
        .bind_worker_attempt(&s.a.id, generation, Some("child-chat"), None, NOW + 3)
        .unwrap();
    s
}
