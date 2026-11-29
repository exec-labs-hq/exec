//! A stale no-stop snapshot cannot authorize later startup-failure side effects.
use super::super::executor_select::ExecutorError;
use super::super::launch::{list_admitting_attempts, AdmittingAttempt};
use super::super::tests::{item, setup, Harness, NOW};
use super::super::worker_issuer;
use exec_domain::orchestration::service::DelegateRequest;
use exec_domain::store::orchestration::StopMode;

fn ready() -> (Harness, AdmittingAttempt, String) {
    let h = setup();
    h.store
        .lock_connection()
        .unwrap()
        .execute_batch(
            "UPDATE threads SET repository_id=NULL,kind='task',branch='';
         UPDATE runs SET repository_id=NULL;
         UPDATE conversations SET purpose='personal';",
        )
        .unwrap();
    let mut writer = item("writer", "Change the document");
    writer.role = Some("implementer".into());
    writer.agent = Some("antigravity_cli".into());
    h.service
        .delegate(
            &h.root_conv,
            &DelegateRequest {
                items: vec![writer],
                window: None,
            },
            NOW,
        )
        .unwrap();
    h.engine.launch_pass(NOW + 1).unwrap();
    let attempt = list_admitting_attempts(&h.store).unwrap().remove(0);
    let cid = attempt.child_conversation_id.clone().unwrap();
    worker_issuer::bind_and_issue(
        &h.store,
        &attempt.worker_id,
        attempt.generation,
        &cid,
        None,
        true,
        NOW + 2,
    )
    .unwrap();
    h.store.lock_connection().unwrap().execute(
        "INSERT INTO orchestration_delegation_receipts(id,run_id,user_id,role_id,state,worker_id,created_at_ms,updated_at_ms)
         VALUES('startup-receipt',?1,'user-1','implementer','started',?2,?3,?3)",
        (&attempt.run_id,&attempt.worker_id,NOW)).unwrap();
    (h, attempt, cid)
}

type FailureTruth = (String, Option<String>, i64, i64, bool, String, String);

fn truth(h: &Harness, attempt: &AdmittingAttempt, cid: &str) -> FailureTruth {
    h.store.lock_connection().unwrap().query_row(
        "SELECT a.state,a.failure_code,(SELECT COUNT(*) FROM worktree_write_leases WHERE holder_worker_id=w.id),
          (SELECT COUNT(*) FROM conversation_items WHERE conversation_id=?2 AND kind='error'),
          (SELECT revoked_at_ms IS NOT NULL FROM mcp_conversation_capabilities WHERE conversation_id=?2),
          (SELECT state FROM conversations WHERE id=?2),
          (SELECT state||':'||COALESCE(failure_code,'') FROM orchestration_delegation_receipts WHERE worker_id=w.id)
         FROM orchestration_workers w JOIN orchestration_worker_attempts a
          ON a.worker_id=w.id AND a.generation=w.current_generation WHERE w.id=?1",
        (&attempt.worker_id,cid),|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?,r.get(5)?,r.get(6)?))
    ).unwrap()
}

#[test]
fn bind_failure_atomic_rechecks_stop_accepted_after_a_no_stop_snapshot_before_any_failure_write() {
    let (h, attempt, cid) = ready();
    let no_stop:bool=h.store.lock_connection().unwrap().query_row(
        "SELECT NOT EXISTS(SELECT 1 FROM orchestration_stop_operation_targets WHERE worker_id=?1 AND generation=?2)",
        (&attempt.worker_id,attempt.generation),|r|r.get(0)).unwrap();
    assert!(no_stop);
    h.service
        .stop(&h.root_conv, "/root/writer", StopMode::Stop, NOW + 3)
        .unwrap();
    let before = truth(&h, &attempt, &cid);
    let error = ExecutorError::pre_start("spawn_failed", "Create was cancelled");
    super::failure::record(&h.service, &attempt, &cid, &error, NOW + 4).unwrap();
    assert_eq!(
        truth(&h, &attempt, &cid),
        before,
        "the accepted stop must win despite the earlier caller snapshot"
    );
}

#[test]
fn bind_failure_atomic_rolls_back_error_grant_child_state_and_settlement_on_storage_failure() {
    let (h, attempt, cid) = ready();
    let before = truth(&h, &attempt, &cid);
    h.store
        .lock_connection()
        .unwrap()
        .execute_batch(
            "CREATE TRIGGER fail_initial_settlement BEFORE UPDATE ON orchestration_delegation_receipts
         WHEN NEW.state='settled' BEGIN SELECT RAISE(ABORT,'settlement fault'); END;",
        )
        .unwrap();
    let error = ExecutorError::pre_start("spawn_failed", "Create failed");
    assert!(super::failure::record(&h.service, &attempt, &cid, &error, NOW + 4).is_err());
    assert_eq!(
        truth(&h, &attempt, &cid),
        before,
        "no partial failure mutation may commit"
    );
}

#[test]
fn bind_failure_atomic_commits_ordinary_failure_once_with_its_existing_receipt_and_notice() {
    let (h, attempt, cid) = ready();
    let error = ExecutorError::pre_start("spawn_failed", "Create failed");
    assert!(super::failure::record(&h.service, &attempt, &cid, &error, NOW + 4).unwrap());
    assert_eq!(
        truth(&h, &attempt, &cid),
        (
            "failed".into(),
            Some("spawn_failed".into()),
            0,
            1,
            true,
            "failed".into(),
            "settled:spawn_failed".into()
        )
    );
    assert!(!super::failure::record(&h.service, &attempt, &cid, &error, NOW + 5).unwrap());
    let notices:i64=h.store.lock_connection().unwrap().query_row(
        "SELECT COUNT(*) FROM orchestration_messages WHERE about_worker_id=?1 AND event='settled'",
        [&attempt.worker_id],|r|r.get(0)).unwrap();
    assert_eq!(notices, 1);
}
